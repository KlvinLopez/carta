#!/usr/bin/env node
/**
 * La noche de La Ceiba (T-4.67, Spec 008): dieciséis teléfonos a la vez, cada uno en su navegador aislado, contra uvicorn
 * con DOS workers y PostgreSQL, detrás del frente HTTPS con dos nombres (`frente.mjs`). Cuatro mesas de tres comensales,
 * dos meseros, la capitana y la dueña, desde escanear hasta dejar las mesas libres, con ocho tropiezos (AC-46.3).
 *
 *   npm --prefix frontend ci
 *   NODE_PATH="$(npm root -g)" node frontend/scripts/noche.mjs [--semilla N] [--salida CARPETA]
 *
 * **No corre en la CI ni en `verificar-todo.mjs`**: se corre antes de cada versión (`/orquestar`, 05 §6). Construye su
 * propio build con un proveedor de acceso que no existe (la dueña entra sin Google por fuera de Carta) y levanta su
 * propio servidor con base nueva: **no recibe ninguna dirección** y se niega a empezar contra otra máquina (AC-46.9).
 *
 * Termina en rojo si un platillo confirmado no está en una comanda exactamente una vez, si el personal ve en una comanda
 * otra cosa, si lo cobrado no es lo que vio la persona antes de pagar y después, o no es la suma de sus comandas
 * (AC-46.2), si un teléfono recibe algo de otra mesa, si hay un error del servidor, un error de consola o de red que
 * nadie provocó, o un problema grave de accesibilidad (AC-46.4). La semilla de la primera línea repite el orden de las
 * acciones (AC-46.5). Sólo en Chromium.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';

import {
  BARRA,
  abrirCampana,
  abrirMiCuenta,
  abrirMiMesa,
  abrirNavegador,
  ComensalHttp,
  ESPERA_DE_LA_PAGINA_MS,
  esperar,
  esperarA,
  irALaMesa,
  limpio,
  MOTOR,
  pedir,
  PersonalDeGuion,
  PIN_DESARROLLO,
  prepararServidor,
  RAIZ,
  resumirMotor,
  secreto,
  SLUG,
  unirseEnPantalla,
  urlDeLaBase,
  volverAlMenu,
  abrirCantidadYNota,
  CONFIRMAR,
  confirmarMiOrden,
} from './comun.mjs';
import { abrirFrente, POLITICA_DE_ACCESO, PROVEEDOR_FALSO } from './frente.mjs';
import { aparatosYPinesEnClaro, compararCobros, compararComanda, compararConsumo, compararPlatillos, compararPropinas, compararVistas, leerComanda, propinaDelPlan } from './noche-cuenta.mjs';
import { crearRevisor, crearVigia, erroresDelRegistro, salidaOcupada } from './noche-vigia.mjs';
import { CAPITANA, huella, leerArgumentos, MESEROS, planear } from './noche-plan.mjs';
import { loQueNoDebeSalir } from './verificar-todo.mjs';

const CORREO = 'duena@ejemplo.com';
/** Cuántas comprobaciones hace la noche entera. Si salen otras, está en rojo: una noche a medias no es verde. */
const PASOS = 31;
/** Las pantallas que la noche revisa con axe. Si una no se llegó a visitar, está en rojo. */
const PANTALLAS = [
  'comensal: menú', 'comensal: platillo', 'comensal: unirse', 'comensal: mesa completa', 'comensal: bienvenida', 'comensal: nombre', 'comensal: pedir algo al mesero',
  'comensal: agregar a alguien', 'comensal: mi mesa', 'comensal: cerrar mi cuenta', 'comensal: cuenta cerrada',
  'comensal: pagar otra cuenta', 'comensal: mesa cerrada',
  'personal: código del aparato', 'personal: quién eres', 'personal: PIN', 'personal: mesas', 'personal: mesa', 'personal: dar entrada',
  'personal: agotado', 'personal: validar pago', 'personal: mesa con cuentas cerradas', 'personal: correcciones',
  'personal: dejar su cuenta', 'personal: liberar la mesa', 'personal: mesa limpia',
  'panel: acceso', 'panel: menú', 'panel: personal', 'panel: autorizar aparato', 'panel: pedidos', 'panel: mesa',
];
/** Cuánto se espera a que algo se vea o conste. Con la máquina llena todo tarda: el tope es amplio a propósito. */
const TOPE_MS = 60_000;
/** Lo que puede tardar el build, y la noche entera: pasado, algo no contesta. Una noche dura de uno a dos minutos (04 §11). */
const PLAZO_BUILD_MS = 5 * 60_000; // [supuesto]
const PLAZO_NOCHE_MS = 20 * 60_000; // [supuesto]

// ── Antes de crear nada ──────────────────────────────────────────────────────────────────────────────────────────

let opciones;
try {
  opciones = leerArgumentos(process.argv.slice(2));
  if (MOTOR !== 'chromium') throw new Error('La noche sólo corre en Chromium (el motor de Safari lo cubren los guiones de T-4.51).');
  urlDeLaBase(); // la base también es una dirección: sólo la de esta máquina
  const motivo = opciones.salida ? salidaOcupada(resolve(opciones.salida)) : null;
  if (motivo) throw new Error(motivo);
} catch (error) {
  console.error(limpio(`✗ La noche no empieza: ${error.message}`));
  process.exit(2);
}

const semilla = opciones.semilla ?? randomInt(0, 2 ** 31);
const salida = resolve(opciones.salida ?? mkdtempSync(join(tmpdir(), 'carta-noche-')));
mkdirSync(salida, { recursive: true });

const registro = [];
function decir(...partes) {
  const texto = limpio(partes.join(' '));
  registro.push(texto);
  console.log(texto);
}

decir(`Semilla: ${semilla} · para repetir: node frontend/scripts/noche.mjs --semilla ${semilla}`);

const fallos = [];
let corridos = 0;
function comprobar(nombre, condicion, detalle = '') {
  corridos += 1;
  decir(`  ${condicion ? '✓' : '✗'} ${condicion ? '' : `[${vigia.pasoActual()}] `}${nombre}${!condicion && detalle ? ` — ${detalle}` : ''}`);
  if (!condicion) fallos.push(nombre);
}

const acciones = [];
const vigia = crearVigia({ carpetaDeCapturas: salida, decir });
const { revisar, arreglados, pantallas, textos, graves, conocidos } = crearRevisor({ vigia });

/**
 * Las acciones pedidas, en el orden que la semilla repite (AC-46.5). Lo que va a la vez se anota por ramas: cada una
 * guarda lo suyo y al juntarse entran en el orden en que se declararon, no en el que el reloj las dejó terminar.
 */
const rama = new AsyncLocalStorage();
const anotar = (quien, accion) => (rama.getStore() ?? acciones).push(`${vigia.pasoActual()} · ${quien} · ${accion}`);

function empezar(nombre) {
  vigia.paso(nombre);
  decir(`▶ ${nombre}`);
}

/** Lo que hace una persona: si falla, el rojo dice en qué paso, quién, qué se esperaba y con qué captura. */
async function de(persona, accion, hacer) {
  anotar(persona.quien, accion);
  try {
    return await hacer(persona.pagina);
  } catch (error) {
    if (error.noche) throw error;
    const captura = persona.pagina ? vigia.capturar(persona.pagina, `${persona.quien}-${accion}`) : null;
    const lineas = String(error.message).split('\n').filter(Boolean).slice(0, 5).join(' · ');
    const nuevo = new Error(`[${vigia.pasoActual()}] ${persona.quien} no pudo «${accion}»: ${lineas}${captura ? ` · captura ${captura}` : ''}`);
    nuevo.noche = true;
    throw nuevo;
  }
}

/** Las que van «a la vez» salen juntas; si una falla, se espera a las demás. */
async function juntas(trabajos) {
  const ramas = trabajos.map(() => []);
  const resultados = await Promise.allSettled(trabajos.map((hacer, i) => rama.run(ramas[i], async () => hacer())));
  (rama.getStore() ?? acciones).push(...ramas.flat());
  const rotas = resultados.filter((r) => r.status === 'rejected');
  for (const r of rotas.slice(1)) decir(`  ✗ ${r.reason.message}`);
  if (rotas.length > 0) throw rotas[0].reason;
  return resultados.map((r) => r.value);
}

// ── Lo que se ve en cada pantalla ────────────────────────────────────────────────────────────────────────────────

const boton = (donde, nombre, exact = true) => donde.getByRole('button', typeof nombre === 'string' ? { name: nombre, exact } : { name: nombre });
const dialogo = (pagina, nombre) => (nombre ? pagina.getByRole('dialog', { name: nombre }) : pagina.getByRole('dialog').last());
const aCentavos = (texto) => Math.round(Number(String(texto).replace(/[^0-9.]/g, '')) * 100);
const pesos = (centavos) => `$${(centavos / 100).toFixed(2)}`;

async function escanear(c, carta, codigo) {
  await de(c, 'escanear', async (p) => {
    await p.goto(`${carta}/m/${codigo}`);
    await boton(p, /^Unirme a la mesa \d+$/).waitFor();
    await p.locator('[aria-label^="Ver "]').first().waitFor();
  });
}

/**
 * La respuesta con éxito que va a provocar el toque siguiente. Si el toque falla antes, el plazo de esta espera no queda
 * suelto: un rechazo sin atrapar tumbaría el guion sin su informe.
 */
function respuestaDe(p, ruta, metodo = 'POST') {
  const respuesta = p.waitForResponse((r) => r.request().method() === metodo && ruta(r.url()) && r.ok(), { timeout: TOPE_MS });
  respuesta.catch(() => {});
  return respuesta;
}

/** Teclea las cifras en la hoja «Unirme» y devuelve el `miembro_id` con que el servidor la sentó. */
async function unirse(c, cifras) {
  return de(c, 'unirse con las seis cifras', async (p) => {
    const respuesta = respuestaDe(p, (url) => url.endsWith('/api/v1/p/sesion/entrar'));
    if (await dialogo(p).isVisible()) {
      await dialogo(p).getByLabel('Las seis cifras de la entrada').fill(cifras);
      await boton(dialogo(p), 'Entrar a la mesa').click();
    } else {
      await unirseEnPantalla(p, cifras);
    }
    const { miembro } = await (await respuesta).json();
    await dialogo(p).waitFor({ state: 'hidden' });
    (c.lugares ??= []).push(miembro.id);
    c.porVer = new Set(); // un lugar nuevo empieza con la orden vacía
    return miembro.id;
  });
}

/** La pantalla de la mesa y la hoja de la campana, por donde esta noche no pasa nadie más: quien llega primero las enseña. */
async function verLaBienvenida(c, p) {
  if (pantallas().includes('comensal: bienvenida')) return;
  await irALaMesa(p);
  await revisar(p, 'comensal: bienvenida', c.quien);
  await boton(p, 'Ver el menú').click();
  const hoja = await abrirCampana(p);
  await revisar(p, 'comensal: pedir algo al mesero', c.quien);
  await cerrarHoja(p, hoja, 'Cerrar');
}

/** Desde «Mi mesa», tocando su propio círculo. Ahí se queda: es donde está «Agregar a alguien». */
async function ponerseNombre(c) {
  await de(c, `ponerse el nombre ${c.nombre}`, async (p) => {
    await verLaBienvenida(c, p);
    const miMesa = await abrirMiMesa(p);
    await boton(miMesa, /^Tú, .+\. Cambiar mi nombre$/).click();
    const hoja = dialogo(p, '¿Cómo te llamamos?');
    await hoja.getByLabel('Tu nombre').fill(c.nombre);
    await revisar(p, 'comensal: nombre', c.quien);
    await boton(hoja, 'Guardar').click();
    await hoja.waitFor({ state: 'hidden' });
    await boton(miMesa, `Tú, ${c.nombre}. Cambiar mi nombre`).waitFor();
  });
}

/** De donde esté (el menú o «Mi mesa») a un platillo y de vuelta, dejando uno en la orden. */
async function agregar(c, platillo) {
  await de(c, `agregar ${platillo}`, async (p) => {
    await volverAlMenu(p);
    // Un platillo del «Top 3» sale dos veces en la carta: se toca el primero, como haría quien lo ve arriba.
    const tarjeta = boton(p, `Ver ${platillo}`).first();
    await tarjeta.click();
    await revisar(p, 'comensal: platillo', c.quien);
    await boton(p, /^Agregar · /).click();
    await p.getByText('Agregado a tu orden').waitFor();
    (c.porVer ??= new Set()).add(platillo);
    await boton(p, 'Volver al menú').first().click();
    await boton(p, BARRA).waitFor();
  });
}

/** Lo que «Mi mesa» dice que voy a pedir: `{platillo: cantidad}`. */
async function leerOrden(hoja) {
  const mios = 'button[aria-label^="Cantidad y nota de "]';
  await hoja.locator(mios).first().waitFor();
  // La cantidad se lee del renglón, sin abrir nada: «2 × Pozole», y con uno solo, sólo el nombre.
  return hoja.locator(mios).evaluateAll((botones) =>
    Object.fromEntries(
      botones.map((boton) => {
        const li = boton.closest('li');
        const ver = li.querySelector('[aria-label$=": ver el platillo"]')?.getAttribute('aria-label');
        return [boton.getAttribute('aria-label').slice('Cantidad y nota de '.length), Number((ver ?? li.textContent).match(/^(\d+) × /)?.[1] ?? 1)];
      }),
    ),
  );
}

/**
 * Lo que este teléfono va a confirmar, leído de su pantalla **cuando ya enseña todo lo que su dueño agregó**. «Agregado»
 * sale con la respuesta del servidor, pero una lectura de la mesa que salió antes puede llegar después y pintar un
 * instante la orden sin ese platillo; la siguiente lo corrige. Se lee la página entera: lo que sobre también cuenta.
 */
async function leerLoPedido(c, hoja) {
  for (const nombre of c.porVer ?? []) await hoja.getByRole('button', { name: `Cantidad y nota de ${nombre}`, exact: true }).waitFor();
  const orden = await leerOrden(hoja);
  c.porVer?.clear();
  return orden;
}

const yaConfirmada = (hoja) => boton(hoja, 'Cambiar orden').or(hoja.getByText('Tu ronda ya salió. ¿Quieres algo más?')).first();

async function cerrarHoja(p, hoja, nombre) {
  await boton(hoja, nombre).click();
  await hoja.waitFor({ state: 'hidden' });
}

/** Confirma lo que hay en la orden y lo anota como visto en este teléfono. */
async function confirmar(c, { antes, despues } = {}) {
  await de(c, 'confirmar mi orden', async (p) => {
    const miMesa = await abrirMiMesa(p);
    const orden = await leerLoPedido(c, miMesa);
    await revisar(p, 'comensal: mi mesa', c.quien);
    await antes?.(p, miMesa);
    await confirmarMiOrden(miMesa);
    await despues?.(p, miMesa);
    await yaConfirmada(miMesa).waitFor();
    c.confirmado.push(orden);
    await volverAlMenu(p);
  });
}

// ── El personal ──────────────────────────────────────────────────────────────────────────────────────────────────

async function irAMesas(p) {
  const volver = boton(p, '← Mesas');
  if (await volver.isVisible()) await volver.click();
  await p.getByRole('heading', { name: 'Mesas', exact: true }).first().waitFor();
}

async function abrirMesa(p, numero) {
  await irAMesas(p);
  await boton(p, new RegExp(`^Mesa ${numero}, `)).click();
  const detalle = p.locator(`section[aria-label="Mesa ${numero}"]`);
  await detalle.waitFor();
  return detalle;
}

const tarjetaDe = (p, miembro) => p.locator(`[data-miembro="${miembro}"]`);

/** Toca y espera a que el servidor conteste: las hojas se cierran al tocar, así que verlas cerradas no dice nada. */
async function tocarYConstar(p, control, ruta) {
  const respuesta = respuestaDe(p, (url) => url.endsWith(ruta));
  await control.click();
  await respuesta;
}

/** «Dar entrada» en la pantalla del mesero: deja la hoja abierta y devuelve las cifras. */
async function darEntrada(persona, numero) {
  return de(persona, `dar entrada en la mesa ${numero}`, async (p) => {
    const detalle = await abrirMesa(p, numero);
    await boton(detalle, 'Dar entrada').click();
    return leerCifras(persona, numero);
  });
}

async function leerCifras(persona, numero, distintaDe) {
  const p = persona.pagina;
  const grupo = dialogo(p, `Mesa ${numero}: dar entrada`).getByRole('group', { name: /^Cifras de la llave: / });
  let cifras = '';
  const hay = await esperarA(async () => {
    cifras = String(await grupo.getAttribute('aria-label')).replace(/\D/g, '');
    return cifras.length === 6 && cifras !== distintaDe;
  }, { plazo: TOPE_MS });
  if (!hay) throw new Error('Se esperaban seis cifras nuevas en la hoja «Dar entrada».');
  secreto(cifras, 'cifras');
  await revisar(p, 'personal: dar entrada', persona.quien);
  return cifras;
}

/**
 * «Listo», como lo toca un mesero: cuando ya ve sentados a quienes entraron (`sentados`). Tocarlo en el mismo instante en
 * que la mesa libre abre su sesión hacía que Carta devolviera la hoja en un teléfono lento (fila de T-4.67 en 04 §11; lo
 * corrigió T-4.69). La noche sigue esperando porque así lo hace una persona.
 */
const cerrarEntrada = async (p, numero, sentados = []) => {
  for (const miembro of sentados) await tarjetaDe(p, miembro).waitFor({ state: 'attached' });
  const hoja = dialogo(p, `Mesa ${numero}: dar entrada`);
  await boton(hoja, 'Listo').click();
  await hoja.waitFor({ state: 'hidden' });
};

/**
 * «Atender» y «Servida» de la comanda `n`: cada quien ve el cambio antes de seguir. Antes de tocar, lee de la tarjeta qué
 * platillos ve y los compara con `esperada`; devuelve lo que no cuadra, o `null`.
 */
async function servir(persona, numero, n, esperada) {
  return de(persona, `atender y servir la comanda ${n} de la mesa ${numero}`, async (p) => {
    const detalle = await abrirMesa(p, numero);
    const comanda = detalle.locator(`[aria-label="Comanda ${n}"]`);
    await boton(comanda, 'Atender').waitFor();
    const vista = leerComanda(
      await comanda.evaluate((tarjeta) => {
        // Sólo el texto propio: ni la inicial del avatar, ni la nota, ni el botón «Cancelar».
        const suelto = (e) => [...e.childNodes].filter((h) => h.nodeType === 3).map((h) => h.textContent).join('').trim();
        return [...tarjeta.querySelectorAll('h4')].map((titulo) => ({
          alias: suelto(titulo),
          lineas: [...titulo.parentElement.querySelectorAll('li')].map((li) => `${suelto(li)}${li.textContent.includes('(cancelado)') ? ' (cancelado)' : ''}`),
        }));
      }),
    );
    const { bien, faltan, sobran } = compararComanda({ vista, esperada });
    const distinta = bien ? null : `mesa ${numero}, comanda ${n} (${persona.quien}): faltan [${faltan.join(' | ')}], sobran [${sobran.join(' | ')}] · captura ${vigia.capturar(p, `comanda-mesa-${numero}-${n}`)}`;
    const servida = comanda.getByRole('status').filter({ hasText: `Comanda ${n}: Servida` });
    // Lo recién movido (la franja que se fue, «Atender» que pasó a «Servida») ignora el toque, como protección del
    // mesero: se toca hasta que conste.
    const hecha = await esperarA(async () => {
      for (const nombre of ['Atender', 'Servida']) {
        if (!(await boton(comanda, nombre).isVisible())) continue;
        await boton(comanda, nombre).click({ timeout: 2000 });
        break;
      }
      return (await servida.count()) > 0;
    }, { plazo: TOPE_MS, paso: 600 });
    if (!hecha) throw new Error(`La comanda ${n} no quedó «Servida».`);
    return distinta;
  });
}

// ── La cuenta contra la base ─────────────────────────────────────────────────────────────────────────────────────

const filas = (texto) => texto.split('\n').filter(Boolean).map((f) => f.split('|'));

/** Lo que un teléfono lee de su mesa y de su cuenta, y la línea que le avisa de que hay algo nuevo que leer. */
const LECTURAS = /\/api\/v1\/p\/(sesion|cuenta)(\/eventos)?(\?.*)?$/;

/**
 * Las lecturas que un teléfono tiene en camino. La línea de avisos no cuenta: dura minutos y no trae el estado.
 */
function seguirLecturas(pagina) {
  const enCamino = new Set();
  pagina.on('request', (r) => {
    if (r.method() === 'GET' && LECTURAS.test(r.url()) && !r.url().includes('/eventos')) enCamino.add(r);
  });
  pagina.on('requestfinished', (r) => enCamino.delete(r));
  pagina.on('requestfailed', (r) => enCamino.delete(r));
  return enCamino;
}

/** Con forma de token de sesión, armado al correr: es el que la API de los guiones acepta como dueña. */
function tokenDeGuion() {
  const parte = (objeto) => Buffer.from(JSON.stringify(objeto)).toString('base64url');
  const ahora = Math.floor(Date.now() / 1000);
  const datos = { sub: 'duena', user_id: 'duena', email: CORREO, iat: ahora, auth_time: ahora, exp: ahora + 3600, firebase: { sign_in_provider: 'password' } };
  return secreto([parte({ alg: 'RS256', typ: 'JWT' }), parte(datos), randomBytes(32).toString('base64url')].join('.'), 'token');
}

/** Espera una promesa propia del guion con el mismo tope que lo que se ve en pantalla. */
function conPlazoDeNoche(promesa, que) {
  let reloj;
  const vence = new Promise((_, falla) => {
    reloj = setTimeout(() => falla(new Error(`${que} no ocurrió en ${TOPE_MS / 1000} s.`)), TOPE_MS);
  });
  return Promise.race([promesa, vence]).finally(() => clearTimeout(reloj));
}

/** Los programas que la noche lanzó y aún corren: se matan si el guion sale. */
const hijos = new Set();

/** El frontend de este árbol con el proveedor de acceso de mentira, en una copia sin ningún `.env`: `frontend/dist` no se toca. */
async function construir(carpeta) {
  const origen = join(RAIZ, 'frontend');
  const destino = join(carpeta, 'frontend');
  const seCopia = (desde) => {
    const dentro = relative(origen, desde);
    return !['node_modules', 'dist'].includes(dentro) && !dentro.split(sep).some((parte) => parte.startsWith('.env'));
  };
  cpSync(origen, destino, { recursive: true, filter: seCopia });
  symlinkSync(join(origen, 'node_modules'), join(destino, 'node_modules'), 'dir');
  // Sin bloquear el hilo: así una señal o el plazo de la noche se atienden mientras compila.
  await new Promise((listo, falla) => {
    const hijo = execFile(
      process.execPath,
      [join(destino, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'],
      { cwd: destino, env: { ...process.env, ...PROVEEDOR_FALSO, VITE_SENTRY_DSN: '', VITE_SW_APAGADO: '' }, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: PLAZO_BUILD_MS, killSignal: 'SIGKILL' },
      (error, stdout, stderr) => {
        hijos.delete(hijo);
        if (!error) return listo();
        const porque = error.killed ? `pasó de ${PLAZO_BUILD_MS / 60_000} min` : String(stderr || stdout || '').split('\n').slice(-12).join('\n');
        falla(new Error(`El build del frontend falló:\n${porque}`));
      },
    );
    hijos.add(hijo);
  });
  return join(destino, 'dist');
}

// ── La noche ─────────────────────────────────────────────────────────────────────────────────────────────────────

async function noche() {
  const inicio = Date.now();
  // Antes de crear nada que haya que borrar: con una señal atendida, `exit` corre y no queda ni carpeta ni programa.
  for (const senal of ['SIGINT', 'SIGTERM']) process.on(senal, () => process.exit(130));
  const trabajo = mkdtempSync(join(tmpdir(), 'carta-noche-build-'));
  process.on('exit', () => {
    for (const hijo of hijos) hijo.kill('SIGKILL');
    rmSync(trabajo, { recursive: true, force: true });
  });
  const plazo = setTimeout(() => {
    decir(`✗ La noche pasó de ${PLAZO_NOCHE_MS / 60_000} min [supuesto] en «${vigia.pasoActual()}»: algo se quedó sin contestar.`);
    decir(`ROJO · semilla ${semilla} · para repetirla: node frontend/scripts/noche.mjs --semilla ${semilla}`);
    writeFileSync(join(salida, 'noche.log'), `${registro.join('\n')}\n`);
    process.exit(1);
  }, PLAZO_NOCHE_MS);
  let frente;
  let servidor;
  let navegador;
  let plan;
  let codigos = [];
  const antes = new Map();
  const visto = new Map();
  const lecturas = [];
  const codigosDeAparato = [];
  try {
    empezar('preparar');
    const dist = await construir(trabajo);
    const token = tokenDeGuion();
    frente = await abrirFrente({ token, uid: 'duena' });
    servidor = await prepararServidor({
      dist,
      token,
      entorno: { DOMINIO: new URL(frente.carta).host, DOMINIO_PANEL: new URL(frente.panel).host, ...POLITICA_DE_ACCESO },
    });
    frente.estado.destino = servidor.puerto;
    const sql = servidor.sql;
    const platillos = sql(
      `select p.nombre from platillo p join restaurante r on r.id = p.restaurante_id join categoria_menu c on c.id = p.categoria_id
        where r.slug = '${SLUG}' and p.activo and p.disponible and c.activa order by p.nombre collate "C"`,
    ).split('\n');
    plan = planear(semilla, platillos.length);
    const mesas = servidor.mesas();
    codigos = mesas.map((m) => m.codigo);
    const codigoDe = (numero) => mesas.find((m) => m.numero === numero).codigo;
    const t = plan.tropiezos;
    const platillo = (i) => platillos[i];

    navegador = await abrirNavegador(frente.opciones);
    async function telefono(quien) {
      const contexto = await navegador.newContext({ locale: 'es-MX', timezoneId: 'America/Mexico_City', viewport: { width: 390, height: 844 } });
      contexto.setDefaultTimeout(TOPE_MS);
      contexto.setDefaultNavigationTimeout(TOPE_MS);
      const pagina = await contexto.newPage();
      vigia.vigilar(pagina, quien);
      return { quien, contexto, pagina };
    }

    const nombreRepetido = new Set();
    const comensales = [];
    for (const c of plan.comensales) {
      const numero = plan.mesas[c.mesa];
      let quien = `mesa ${numero}, ${c.nombre}`;
      if (nombreRepetido.has(quien)) quien = `${quien} (segunda)`;
      nombreRepetido.add(quien);
      const persona = { ...c, ...(await telefono(quien)), numero, confirmado: [], miembro: null };
      persona.enCamino = seguirLecturas(persona.pagina);
      persona.pagina.on('response', (r) => {
        if (r.request().method() !== 'GET' || r.status() !== 200 || new URL(r.url()).pathname !== '/api/v1/p/sesion') return;
        lecturas.push(
          // Con plazo: el cuerpo de una respuesta que se corta a la mitad puede no llegar ni fallar nunca.
          conPlazoDeNoche(r.json(), `el cuerpo de una lectura de ${quien}`)
            .then((m) => ({ quien, sesion: m.id, mesa: m.mesa.numero, yo: m.yo, miembros: m.miembros.map((x) => x.id), comandas: (m.comandas ?? []).map((x) => x.id) }))
            .catch(() => null), // la página se fue, o la señal se cortó, antes de entregar el cuerpo
        );
      });
      // El aviso «Entró X» tapa la parte de arriba: la persona toca «Está bien», como haría cualquiera. Con una hoja abierta
      // el aviso queda detrás y no se toca: la hoja no lo necesita.
      const aviso = boton(persona.pagina, 'Está bien').first();
      await persona.pagina.addLocatorHandler(
        aviso,
        async () => {
          if (await persona.pagina.getByRole('dialog').isVisible()) return;
          // Si entre tanto se abrió una hoja o el aviso se fue, se quedará para la siguiente vez.
          await aviso.click({ timeout: 2000 }).catch(() => {});
          await esperar(ESPERA_DE_LA_PAGINA_MS); // el hueco que deja no recibe toques durante un momento
        },
        { noWaitAfter: true },
      );
      comensales.push(persona);
    }
    const comensal = (id) => comensales.find((c) => c.id === id);
    const deLaMesa = (m) => comensales.filter((c) => c.mesa === m);

    const personal = [];
    for (const [i, nombre] of MESEROS.entries()) {
      personal.push({ persona: nombre, mesas: [2 * i, 2 * i + 1], ...(await telefono(`${nombre} (mesa ${plan.mesas[2 * i]} y ${plan.mesas[2 * i + 1]})`)) });
    }
    const meseros = [...personal];
    const capitana = { persona: CAPITANA, ...(await telefono(`${CAPITANA} (capitana)`)) };
    personal.push(capitana);
    const meseroDe = (m) => meseros.find((x) => x.mesas.includes(m));
    const duena = await telefono('la dueña');

    decir(`  Mesas ${plan.mesas.join(', ')}; la ${plan.llena} llena. Teléfonos: ${comensales.length + personal.length + 1}. Carta: ${platillos.length} platillos disponibles.`);

    // ── La dueña y el personal ──
    empezar('la dueña entra');
    await de(duena, 'entrar al panel con el enlace de su correo', async (p) => {
      await p.goto(`${frente.panel}/admin`);
      await p.locator('#correo-acceso').waitFor();
      await revisar(p, 'panel: acceso', duena.quien);
      await p.locator('#correo-acceso').fill(CORREO);
      await boton(p, 'Enviar enlace').click();
      await p.getByText('Te enviamos un enlace a').waitFor();
      await p.goto(`${frente.google.enlaces.at(-1)}?apiKey=${PROVEEDOR_FALSO.VITE_FIREBASE_API_KEY}&oobCode=codigo-1&mode=signIn&lang=es`);
      await p.getByRole('heading', { name: 'Menú', exact: true }).waitFor();
      await revisar(p, 'panel: menú', duena.quien);
    });

    empezar('los aparatos del personal');
    for (const x of personal) {
      vigia.esperar({ quien: x.quien, ruta: `/api/v1/op/personal/${SLUG}`, estado: 403, veces: 1, motivo: 'aparato nuevo: la lista de nombres le contesta que no está autorizado' });
    }
    await juntas(
      personal.map((x) => () =>
        de(x, 'abrir la app del personal', async (p) => {
          await p.goto(`${frente.carta}/staff/${SLUG}`);
          const qr = p.getByRole('img', { name: /^Código QR de / });
          await qr.waitFor();
          x.codigo = /[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}/.exec(await qr.getAttribute('aria-label'))[0];
          codigosDeAparato.push(secreto(x.codigo, 'codigo-de-aparato'));
          await revisar(p, 'personal: código del aparato', x.quien);
        }),
      ),
    );
    await de(duena, 'ir a Personal', async (p) => {
      await p.getByRole('link', { name: 'Personal', exact: true }).click();
      await p.getByRole('heading', { name: /^Aparatos autorizados/ }).waitFor();
      await revisar(p, 'panel: personal', duena.quien);
    });
    for (const x of personal) {
      await de(duena, `autorizar el teléfono de ${x.persona}`, async (p) => {
        await boton(p, 'Autorizar un aparato').click();
        const hoja = dialogo(p, 'Autorizar un aparato');
        await revisar(p, 'panel: autorizar aparato', duena.quien);
        await hoja.getByLabel('Código del aparato').fill(x.codigo);
        await hoja.getByLabel('Nombre del aparato').fill(`Teléfono de ${x.persona}`);
        await boton(hoja, 'Autorizar aparato').click();
        await hoja.waitFor({ state: 'hidden' });
      });
    }
    await juntas(
      personal.map((x) => () =>
        de(x, `entrar como ${x.persona} con su PIN`, async (p) => {
          await p.getByRole('heading', { name: '¿Quién eres?' }).waitFor();
          await revisar(p, 'personal: quién eres', x.quien);
          await boton(p, `Entrar como ${x.persona}`).click();
          await boton(p, 'Entrar').waitFor();
          await revisar(p, 'personal: PIN', x.quien);
          for (const d of PIN_DESARROLLO) await boton(p, d).click();
          await boton(p, 'Entrar').click();
          await p.getByRole('heading', { name: 'Mesas', exact: true }).first().waitFor();
          await revisar(p, 'personal: mesas', x.quien);
        }),
      ),
    );
    comprobar('la dueña autorizó los tres teléfonos y el personal entró con su PIN', Number(sql(`select count(*) from aparato_personal where activo`)) === 3, 'no son 3 los aparatos autorizados');
    await de(duena, 'abrir Pedidos', async (p) => {
      await p.getByRole('link', { name: 'Pedidos', exact: true }).click();
      await boton(p, `Mesa ${plan.mesas[0]}, Libre`).waitFor();
      await revisar(p, 'panel: pedidos', duena.quien);
    });

    // ── Llegan ──
    empezar('todos escanean');
    await juntas(comensales.map((c) => () => escanear(c, frente.carta, codigoDe(c.id === t.mesaLlena ? plan.llena : c.numero))));
    await revisar(comensales[0].pagina, 'comensal: menú', comensales[0].quien);

    empezar('la mesa llena');
    const apoyo = await PersonalDeGuion.entrar(servidor, { persona: 'Chema', aparato: 'Teléfono de apoyo' });
    for (let i = 0; i < 12; i += 1) await ComensalHttp.sentar(servidor, apoyo, { numero: plan.llena, codigo: codigoDe(plan.llena) });
    anotar('doce teléfonos sin pantalla', `ocupar los 12 lugares de la mesa ${plan.llena}`);
    {
      const x = comensal(t.mesaLlena);
      const mesero = meseros[1];
      const cifras = await darEntrada(mesero, plan.llena);
      vigia.esperar({ quien: x.quien, metodo: 'POST', ruta: '/api/v1/p/sesion/entrar', estado: 409, motivo: 'tropiezo: mesa llena' });
      await de(x, 'unirse a la mesa llena', async (p) => {
        await boton(p, /^Unirme a la mesa \d+$/).click();
        const hoja = dialogo(p);
        await hoja.getByLabel('Las seis cifras de la entrada').fill(cifras);
        await revisar(p, 'comensal: unirse', x.quien);
        await boton(hoja, 'Entrar a la mesa').click();
        await hoja.getByText('Esta mesa ya está completa').waitFor();
        await revisar(p, 'comensal: mesa completa', x.quien);
      });
      comprobar(`tropiezo · mesa llena: en la ${plan.llena}, a ${x.quien} se le dijo «Esta mesa ya está completa» y no entró`, Number(sql(`select count(*) from miembro_sesion ms join sesion_grupal s on s.id = ms.sesion_id join mesa m on m.id = s.mesa_id where m.numero = ${plan.llena}`)) === 12, 'no son 12 en la mesa llena');
      await de(mesero, `liberar la mesa ${plan.llena}`, async (p) => {
        await cerrarEntrada(p, plan.llena);
        await boton(p, 'Liberar la mesa').click();
        await boton(dialogo(p, 'Liberar la mesa'), 'Liberar').waitFor();
        await revisar(p, 'personal: liberar la mesa', mesero.quien);
        await boton(dialogo(p, 'Liberar la mesa'), 'Liberar').click();
        await irAMesas(p);
        await boton(p, `Mesa ${plan.llena}, Libre`).waitFor();
      });
      comprobar('la mesa llena se libera desde la pantalla del mesero', sql(`select count(*) from sesion_grupal s join mesa m on m.id = s.mesa_id where m.numero = ${plan.llena} and s.estado in ('activa','lista_para_enviar','cuenta_cerrada','pagada')`) === '0');
      await escanear(x, frente.carta, codigoDe(x.numero));
    }

    empezar('entran');
    let seDijoVencida = false;
    async function sentarMesa(m) {
      const mesero = meseroDe(m);
      const numero = plan.mesas[m];
      const gente = deLaMesa(m);
      let cifras = await darEntrada(mesero, numero);
      const vencido = gente.find((c) => c.id === t.codigoVencido);
      if (vencido) {
        // El único sitio donde la noche toca la base: se envejece la llave que está en pantalla, sin esperar 3 minutos.
        sql(`update llave_mesa set creada_en = creada_en - interval '4 minutes', vence_en = vence_en - interval '4 minutes'
              where id = (select l.id from llave_mesa l join mesa m on m.id = l.mesa_id where m.numero = ${numero} order by l.creada_en desc limit 1)`);
        anotar('la noche', `vencer en la base la llave de la mesa ${numero}`);
        vigia.esperar({ quien: vencido.quien, metodo: 'POST', ruta: '/api/v1/p/sesion/entrar', estado: 409, motivo: 'tropiezo: código de entrada vencido' });
        await de(vencido, 'unirse con un código vencido', async (p) => {
          await boton(p, /^Unirme a la mesa \d+$/).click();
          const hoja = dialogo(p);
          await hoja.getByLabel('Las seis cifras de la entrada').fill(cifras);
          await boton(hoja, 'Entrar a la mesa').click();
          await hoja.getByText('Esa entrada ya no vale').waitFor();
          seDijoVencida = true;
        });
        cifras = await de(mesero, `dar otra llave en la mesa ${numero}`, async (p) => {
          await boton(dialogo(p, `Mesa ${numero}: dar entrada`), 'Dar otra llave').click();
          return leerCifras(mesero, numero, cifras);
        });
        vencido.miembro = await unirse(vencido, cifras);
      }
      const faltan = gente.filter((c) => !c.miembro);
      if (m === plan.porCompanero) {
        const primero = faltan[0];
        primero.miembro = await unirse(primero, cifras);
        await cerrarEntrada(mesero.pagina, numero, gente.map((c) => c.miembro).filter(Boolean));
        await ponerseNombre(primero);
        // Cada quien que entra agrega al siguiente: la llave de un compañero es para una persona.
        let quienDa = primero;
        for (const otro of faltan.slice(1)) {
          const suyas = await de(quienDa, 'enseñar «Agregar a alguien»', async (p) => {
            await boton(p, 'Agregar a alguien').click();
            const hoja = dialogo(p, 'Agregar a alguien');
            const parrafo = hoja.locator('[aria-label^="Cifras: "]');
            await parrafo.waitFor();
            const leidas = String(await parrafo.getAttribute('aria-label')).replace(/\D/g, '');
            secreto(leidas, 'cifras');
            await revisar(p, 'comensal: agregar a alguien', quienDa.quien);
            await cerrarHoja(p, hoja, 'Cerrar');
            return leidas;
          });
          otro.miembro = await unirse(otro, suyas);
          await ponerseNombre(otro);
          quienDa = otro;
        }
      } else {
        await juntas(faltan.map((c) => async () => (c.miembro = await unirse(c, cifras))));
        await cerrarEntrada(mesero.pagina, numero, gente.map((c) => c.miembro));
      }
      await juntas(gente.filter((c) => m !== plan.porCompanero || c.id === t.codigoVencido).map((c) => () => ponerseNombre(c)));
    }
    await juntas(meseros.map((mesero) => async () => {
      for (const m of mesero.mesas) await sentarMesa(m);
    }));
    const porMesa = sql(`select m.numero || ':' || count(*) from miembro_sesion ms join sesion_grupal s on s.id = ms.sesion_id join mesa m on m.id = s.mesa_id
                          where s.estado in ('activa','lista_para_enviar') and ms.estado not in ('retirado','flotante') group by m.numero order by m.numero`);
    const esperadoPorMesa = [...plan.mesas].sort((a, b) => a - b).map((n) => `${n}:3`).join('\n');
    comprobar('doce teléfonos quedaron sentados, tres en cada una de sus cuatro mesas', porMesa === esperadoPorMesa, porMesa.replaceAll('\n', ' '));
    comprobar(
      `tropiezo · código vencido: a ${comensal(t.codigoVencido).quien} se le dijo «Esa entrada ya no vale» y con otra llave entró (la noche envejeció la llave en la base)`,
      seDijoVencida && Boolean(comensal(t.codigoVencido).miembro),
    );

    {
      const deEsaMesa = deLaMesa(plan.mesaRepetida);
      const [a, b] = deEsaMesa.filter((c) => deEsaMesa.filter((x) => x.nombre === c.nombre).length === 2);
      const mesero = meseroDe(plan.mesaRepetida);
      const rotuladas = await de(mesero, `distinguir a las dos personas que se llaman ${a.nombre}`, async (p) => {
        await abrirMesa(p, plan.mesas[plan.mesaRepetida]);
        const tarjetas = [1, 2].map((n) => p.locator(`[aria-label="Comensal ${a.nombre} ●${n}"]`));
        for (const tarjeta of tarjetas) await tarjeta.waitFor();
        await revisar(p, 'personal: mesa', mesero.quien);
        return Promise.all(tarjetas.map((tarjeta) => tarjeta.getAttribute('data-miembro')));
      });
      comprobar(
        `tropiezo · mismo nombre: mesa ${a.numero}, el mesero ve a ${a.nombre} ●1 y a ${a.nombre} ●2, y cada una es una de las dos personas`,
        rotuladas.sort().join() === [a.miembro, b.miembro].sort().join() && a.miembro !== b.miembro,
        `las tarjetas son de ${rotuladas.join(' y ')}`,
      );
    }

    // ── Piden ──
    empezar('sesión borrada');
    {
      const x = comensal(t.sesionBorrada);
      const mesero = meseroDe(x.mesa);
      await agregar(x, platillo(x.ronda1[0]));
      const anterior = x.miembro;
      await de(x, 'perder la sesión del teléfono y volver a abrir la mesa', async (p) => {
        await p.evaluate(() => {
          localStorage.clear();
          sessionStorage.clear();
        });
        await x.contexto.clearCookies();
        await p.goto(`${frente.carta}/m/${codigoDe(x.numero)}`);
        await boton(p, /^Unirme a la mesa \d+$/).waitFor();
      });
      const cifras = await darEntrada(mesero, x.numero);
      x.miembro = await unirse(x, cifras);
      await cerrarEntrada(mesero.pagina, x.numero, [x.miembro]);
      await ponerseNombre(x);
      await de(mesero, `quitar el lugar viejo de ${x.nombre}`, async (p) => {
        await abrirMesa(p, x.numero);
        await boton(tarjetaDe(p, anterior), /^Correcciones de /).click();
        await boton(dialogo(p), 'Quitar de la mesa').waitFor();
        await revisar(p, 'personal: correcciones', mesero.quien);
        await boton(dialogo(p), 'Quitar de la mesa').click();
        await tocarYConstar(p, boton(dialogo(p, /^Quitar a /), 'Quitar de la mesa'), `/miembros/${anterior}/quitar`);
        await p.getByRole('dialog').waitFor({ state: 'hidden' });
      });
      comprobar(`tropiezo · sesión borrada: ${x.quien} volvió a entrar y el mesero quitó su lugar viejo`, anterior !== x.miembro && sql(`select estado from miembro_sesion where id = '${anterior}'`) === 'retirado');
    }

    empezar('ronda 1: piden');
    let recargado = false;
    await juntas(
      comensales.map((c) => async () => {
        if (c.id !== t.recarga) {
          for (const i of c.ronda1) await agregar(c, platillo(i));
          return;
        }
        await agregar(c, platillo(c.ronda1[0]));
        await de(c, 'recargar la página a medio pedido', async (p) => {
          await p.reload();
          const miMesa = await abrirMiMesa(p);
          const orden = await leerOrden(miMesa);
          recargado = orden[platillo(c.ronda1[0])] === 1 && (await p.evaluate(() => performance.getEntriesByType('navigation')[0].type)) === 'reload';
          await volverAlMenu(p);
        });
        await agregar(c, platillo(c.ronda1[1]));
      }),
    );
    comprobar(`tropiezo · recarga a medio pedido: ${comensal(t.recarga).quien} recargó y lo agregado seguía en su orden`, recargado);

    empezar('se agota');
    const agotado = platillo(t.agotado.platillo);
    async function marcar(disponible) {
      await de(capitana, `marcar ${agotado} ${disponible ? 'de vuelta' : 'agotado'}`, async (p) => {
        await irAMesas(p);
        await boton(p, 'Agotado').click();
        const hoja = dialogo(p, 'Agotado');
        await hoja.getByLabel('Buscar platillo').fill(agotado);
        const interruptor = hoja.getByRole('switch', { name: `${agotado}: agotado`, exact: true });
        await interruptor.waitFor();
        await p.waitForFunction(() => document.querySelectorAll('[role=dialog] [role=switch]').length === 1);
        await revisar(p, 'personal: agotado', capitana.quien);
        await esperar(700); // otros resultados mueven las filas, y «Agotado» ignora los toques 600 ms (T-4.83)
        const guardado = respuestaDe(p, (url) => url.includes('/api/v1/op/platillos/') && url.endsWith('/disponible'));
        await interruptor.click();
        await guardado;
        await cerrarHoja(p, hoja, 'Cerrar');
      });
    }
    await marcar(false);

    empezar('ronda 1: confirman');
    let dobles = 0;
    let dobleBien = false;
    let sinRedVisto = false;
    const conAgotado = new Map();
    await juntas(
      comensales.map((c) => async () => {
        if (t.agotado.quienes.includes(c.id)) {
          const k = t.agotado.quienes.indexOf(c.id);
          vigia.esperar({ quien: c.quien, metodo: 'POST', ruta: '/api/v1/p/orden/confirmar', estado: 409, motivo: `tropiezo: se agotó ${agotado}` });
          await de(c, `confirmar con ${agotado} agotado`, async (p) => {
            const miMesa = await abrirMiMesa(p);
            await confirmarMiOrden(miMesa);
            const aviso = miMesa.getByRole('alert').first();
            await aviso.waitFor();
            conAgotado.set(c.id, (await aviso.textContent()).trim());
            await abrirCantidadYNota(miMesa, agotado);
            await boton(miMesa.locator('li').filter({ hasText: agotado }), 'Quitar').click();
            await miMesa.getByText(agotado).waitFor({ state: 'hidden' });
            c.porVer.delete(agotado);
            await volverAlMenu(p);
          });
          await agregar(c, platillo(t.agotado.reemplazos[k]));
          await confirmar(c);
        } else if (c.id === t.dobleToque) {
          const contar = (r) => r.method() === 'POST' && r.url().endsWith('/api/v1/p/orden/confirmar') && (dobles += 1);
          await de(c, 'tocar dos veces «Confirmar mi orden»', async (p) => {
            p.on('request', contar);
            const miMesa = await abrirMiMesa(p);
            const orden = await leerLoPedido(c, miMesa);
            await boton(miMesa, CONFIRMAR).dblclick();
            await yaConfirmada(miMesa).waitFor();
            // Lo que se comprueba es que algo **no** pasa (ni segunda petición ni deshacer): aquí sí se espera un rato fijo.
            await esperar(2000);
            dobleBien = dobles === 1 && !(await boton(miMesa, CONFIRMAR).isVisible());
            c.confirmado.push(orden);
            await volverAlMenu(p);
            p.off('request', contar);
          });
        } else if (c.id === t.sinRed) {
          await confirmarSinRed(c);
        } else {
          await confirmar(c);
        }
      }),
    );

    /** El servidor recibe la confirmación y la respuesta no llega; la persona reintenta cuando vuelve la señal. */
    async function confirmarSinRed(c) {
      const motivo = 'tropiezo: sin red';
      const ruta = '/api/v1/p/orden/confirmar';
      vigia.esperar({ quien: c.quien, tipo: 'red', metodo: 'POST', ruta, motivo });
      // Mientras no hay señal también caen las lecturas, y el lote de analítica y el refresco del menú si les toca salir
      // justo entonces. Cuántas depende de la máquina; son fallos de red, nunca una respuesta del servidor.
      for (const otra of ['/api/v1/p/sesion', '/api/v1/p/sesion/eventos', '/api/v1/p/cuenta', '/api/v1/p/eventos', '/api/v1/p/menu/:slug']) {
        vigia.esperar({ quien: c.quien, tipo: 'red', ruta: otra, veces: [0, 40], pasos: ['ronda 1: confirman'], motivo });
      }
      let llego = 0;
      const sinSenal = (r) => r.abort('internetdisconnected');
      await de(c, 'confirmar y quedarse sin red antes de la respuesta', async (p) => {
        const miMesa = await abrirMiMesa(p);
        const orden = await leerLoPedido(c, miMesa);
        // Las lecturas se cortan antes de tocar, y se espera a las que ya salieron: ninguna puede traer una confirmación
        // que todavía no se ha mandado. Cortarlas al llegar la confirmación dejaba pasar la que iba en camino, el teléfono
        // se enteraba de que quedó y ya no había nada que reintentar.
        await p.route(LECTURAS, sinSenal);
        if (!(await esperarA(async () => c.enCamino.size === 0, { plazo: TOPE_MS }))) throw new Error('Una lectura de la mesa que ya había salido no terminó.');
        let avisarCorte;
        const cortada = new Promise((listo) => (avisarCorte = listo));
        await p.route(
          `**${ruta}`,
          async (peticion) => {
            // Lo que hace el teléfono llega entero al servidor; lo que se pierde es la respuesta.
            const cabeceras = await peticion.request().allHeaders();
            delete cabeceras['content-length'];
            const r = await pedir(`${frente.carta}${ruta}`, { metodo: 'POST', puerto: servidor.puerto, cabeceras: { ...cabeceras, 'x-forwarded-proto': 'https' }, cuerpo: peticion.request().postData() ?? undefined });
            llego = r.estado;
            await c.contexto.setOffline(true);
            await peticion.abort('internetdisconnected');
            avisarCorte();
          },
          { times: 1 },
        );
        await confirmarMiOrden(miMesa);
        // El aviso «Sin conexión» puede salir antes, por una lectura cortada: primero, que la confirmación haya llegado.
        await conPlazoDeNoche(cortada, 'La confirmación que se iba a perder');
        await miMesa.getByRole('alert').filter({ hasText: 'Sin conexión' }).waitFor();
        await c.contexto.setOffline(false);
        // Todavía no ha podido leer cómo quedó: toca otra vez, con la misma clave.
        const repetida = respuestaDe(p, (url) => url.endsWith(ruta));
        await boton(miMesa, CONFIRMAR).click();
        await repetida;
        await p.unroute(LECTURAS, sinSenal);
        await yaConfirmada(miMesa).waitFor();
        sinRedVisto = llego === 200;
        c.confirmado.push(orden);
        await volverAlMenu(p);
      });
    }

    const dichos = t.agotado.quienes.map((id) => `${comensal(id).quien} (la pantalla dijo «${conAgotado.get(id)}»)`);
    comprobar(
      `tropiezo · agotado: ${dichos.join(' y ')} no pudieron confirmar ${agotado}, lo quitaron y pidieron otra cosa`,
      conAgotado.size === 2 && t.agotado.quienes.every((id) => comensal(id).confirmado[0] && !(agotado in comensal(id).confirmado[0])),
    );
    comprobar(`tropiezo · sin red: a ${comensal(t.sinRed).quien} se le perdió la respuesta de una confirmación que sí llegó, reintentó y quedó confirmada`, sinRedVisto);
    comprobar(`tropiezo · doble toque: ${comensal(t.dobleToque).quien} tocó dos veces «Confirmar mi orden» y salió una sola petición`, dobleBien, `salieron ${dobles}`);

    const comandas = () => Number(sql(`select count(*) from comanda c join sesion_grupal s on s.id = c.sesion_id join mesa m on m.id = s.mesa_id where m.numero in (${plan.mesas.join(',')}) and c.estado = 'servida'`));
    /** Cada mesero sirve la comanda `n` de sus mesas y lee en ella lo que la mesa confirmó en esa ronda. */
    async function servirRonda(n) {
      let leidas = 0;
      const distintas = [];
      await juntas(meseros.map((mesero) => async () => {
        for (const m of mesero.mesas) {
          const esperada = deLaMesa(m).filter((c) => c.confirmado[n - 1]).map((c) => ({ alias: c.nombre, platillos: c.confirmado[n - 1] }));
          const distinta = await servir(mesero, plan.mesas[m], n, esperada);
          leidas += 1;
          if (distinta) distintas.push(distinta);
        }
      }));
      comprobar(`ronda ${n}: el personal ve en cada comanda los platillos y cantidades que su mesa confirmó`, leidas === 4 && distintas.length === 0, distintas.sort().join('; '));
    }
    empezar('ronda 1: se sirve');
    await servirRonda(1);
    comprobar('ronda 1: una comanda por mesa, atendida y servida', comandas() === 4, `${comandas()} servidas`);
    await de(duena, 'ver en Pedidos cómo van las mesas', async (p) => {
      for (const n of plan.mesas) await boton(p, `Mesa ${n}, Atendida`).waitFor();
      await boton(p, `Mesa ${plan.mesas[0]}, Atendida`).click();
      await p.locator(`section[aria-label="Mesa ${plan.mesas[0]}"]`).waitFor();
      await revisar(p, 'panel: mesa', duena.quien);
    });

    empezar('ronda 2');
    await marcar(true);
    const otraRonda = comensales.filter((c) => c.ronda2.length > 0);
    await juntas(otraRonda.map((c) => async () => {
      for (const i of c.ronda2) await agregar(c, platillo(i));
    }));
    await juntas(otraRonda.map((c) => () => confirmar(c)));
    await servirRonda(2);
    comprobar('ronda 2: otra comanda por mesa, atendida y servida', comandas() === 8, `${comandas()} servidas`);

    // ── Cuentas ──
    const deja = comensal(plan.cuenta.deja);
    const toma = comensal(plan.cuenta.toma);
    empezar('una cuenta queda en la mesa');
    await de(capitana, `dejar en la mesa la cuenta de ${deja.nombre}`, async (p) => {
      await abrirMesa(p, deja.numero);
      await boton(tarjetaDe(p, deja.miembro), /^Correcciones de /).click();
      await boton(dialogo(p), 'Dejar su cuenta en la mesa').click();
      await boton(dialogo(p, 'Dejar su cuenta en la mesa'), 'Dejar su cuenta en la mesa').waitFor();
      await revisar(p, 'personal: dejar su cuenta', capitana.quien);
      await tocarYConstar(p, boton(dialogo(p, 'Dejar su cuenta en la mesa'), 'Dejar su cuenta en la mesa'), `/miembros/${deja.miembro}/flotante`);
      await p.getByRole('dialog').waitFor({ state: 'hidden' });
    });
    await de(toma, `pagar la cuenta de ${deja.nombre}`, async (p) => {
      const miMesa = await abrirMiMesa(p);
      await boton(miMesa, `Yo pago la de ${deja.nombre}`).click();
      const confirmacion = p.getByRole('button', { name: new RegExp(`^Yo pago la de ${deja.nombre} \\(`) });
      await confirmacion.waitFor();
      await revisar(p, 'comensal: pagar otra cuenta', toma.quien);
      // El botón que paga ignora los toques durante 600 ms al aparecer: se toca hasta que la cuenta deje de estar.
      const tomada = await esperarA(async () => {
        if (await confirmacion.isVisible()) await confirmacion.click({ timeout: 2000 });
        return (await confirmacion.count()) === 0;
      }, { plazo: TOPE_MS, paso: 800 });
      if (!tomada) throw new Error('La cuenta que quedó en la mesa no pasó a la suya.');
      await volverAlMenu(p);
    });
    comprobar(
      'la cuenta de quien ya no está la toma un compañero («Yo pago la de Ana»)',
      sql(`select count(*) from reparto_cargo where miembro_id = '${deja.miembro}'`) === '0' && sql(`select estado from miembro_sesion where id = '${deja.miembro}'`) === 'retirado',
    );

    empezar('cierran sus cuentas');
    const pagan = comensales.filter((c) => c.id !== deja.id);
    await juntas(pagan.map((c) => () =>
      de(c, `cerrar mi cuenta con propina ${c.propina.tipo === 'otra' ? `de $${c.propina.pesos}` : c.propina.texto}`, async (p) => {
        await abrirMiMesa(p);
        const cuenta = await abrirMiCuenta(p);
        await revisar(p, 'comensal: cerrar mi cuenta', c.quien);
        if (c.propina.tipo === 'otra') {
          await boton(cuenta, 'Otra').click();
          await cuenta.getByLabel('Monto de propina (MXN)').fill(String(c.propina.pesos));
          await boton(cuenta, 'Aplicar propina').click();
        } else {
          await boton(cuenta, c.propina.texto).click();
        }
        await boton(cuenta, 'Cerrar mi cuenta').click();
        const tarjeta = p.getByRole('region', { name: 'Para enseñar al mesero' });
        await tarjeta.waitFor();
        if (c.aviso) {
          await p.waitForTimeout(ESPERA_DE_LA_PAGINA_MS); // lo que acaba de cambiar de sitio no atiende toques
          await boton(p, 'Ya pagué').click();
          await boton(p, 'Ya avisaste que pagaste').waitFor();
        }
        await revisar(p, 'comensal: cuenta cerrada', c.quien);
      }),
    ));
    comprobar('las once personas que siguen en la mesa cerraron su cuenta', sql(`select count(*) from miembro_sesion where id in (${pagan.map((c) => `'${c.miembro}'`).join(',')}) and estado = 'cuenta_cerrada'`) === '11');

    empezar('el personal valida los pagos');
    // La mesa de al lado de la que dejó una cuenta: sus tres personas cerraron la suya y ninguna está pagada todavía.
    const cerrada = (deja.mesa + 1) % 4;
    await de(capitana, `mirar la mesa ${plan.mesas[cerrada]} con sus cuentas cerradas`, async (p) => {
      await abrirMesa(p, plan.mesas[cerrada]);
      const listas = await esperarA(async () => (await boton(p, /^Validar el pago de /).count()) === 3, { plazo: TOPE_MS });
      if (!listas) throw new Error('No aparecen las tres cuentas por validar.');
      await revisar(p, 'personal: mesa con cuentas cerradas', capitana.quien);
    });
    let pantallasIguales = 0;
    async function validarMesa(persona, m) {
      for (const c of pagan.filter((x) => x.mesa === m)) {
        const suyo = await de(c, 'enseñar su total al mesero', async (p) => {
          const celda = p.getByRole('region', { name: 'Para enseñar al mesero' }).locator('[data-testid="total"]');
          await celda.waitFor();
          return aCentavos(await celda.textContent());
        });
        antes.set(c.miembro, suyo);
        await de(persona, `validar el pago de ${c.quien}`, async (p) => {
          await abrirMesa(p, plan.mesas[m]);
          await boton(tarjetaDe(p, c.miembro), /^Validar el pago de /).click();
          const hoja = dialogo(p, /^Validar el pago de /);
          const cobrar = aCentavos((await hoja.getByText(/cobrar \$/).textContent()).split('cobrar').at(-1));
          if (cobrar === suyo) pantallasIguales += 1;
          await revisar(p, 'personal: validar pago', persona.quien);
          const si = boton(hoja, /^Sí, cobré/);
          const hecho = await esperarA(async () => {
            if (await si.isVisible()) await si.click({ timeout: 2000 });
            return (await hoja.count()) === 0;
          }, { plazo: TOPE_MS, paso: 800 });
          if (!hecho) throw new Error('El pago no se validó: la hoja sigue abierta.');
          await tarjetaDe(p, c.miembro).getByText('Pagada', { exact: false }).first().waitFor();
        });
      }
    }
    const validador = (m) => (m === plan.validaLaCapitana ? capitana : meseroDe(m));
    await juntas([...meseros, capitana].map((persona) => async () => {
      for (let m = 0; m < 4; m += 1) if (validador(m) === persona) await validarMesa(persona, m);
    }));
    comprobar('cada mesero vio el mismo total que la persona, antes de cobrar', pantallasIguales === 11, `${pantallasIguales} de 11`);
    // Lo último que ve cada quien es su cuenta ya cobrada: ése es el número que se compara con la base.
    await juntas(pagan.map((c) => () =>
      de(c, 'ver su cuenta cobrada', async (p) => {
        const tarjeta = p.getByRole('region', { name: 'Para enseñar al mesero' });
        await tarjeta.getByText(/validó tu pago|Tu pago está validado/).waitFor();
        visto.set(c.miembro, { centavos: aCentavos(await tarjeta.locator('[data-testid="total"]').textContent()) });
      }),
    ));

    empezar('mesa limpia');
    const limpia = 'la mesa se limpió: el teléfono se entera de que su sesión terminó';
    for (const c of pagan) {
      for (const ruta of ['/api/v1/p/sesion', '/api/v1/p/sesion/eventos', '/api/v1/p/cuenta', '/api/v1/p/eventos']) {
        vigia.esperar({ quien: c.quien, ruta, estado: 410, veces: [0, 3], motivo: limpia });
      }
    }
    await juntas(meseros.map((mesero) => async () => {
      for (const m of mesero.mesas) {
        await de(mesero, `marcar limpia la mesa ${plan.mesas[m]}`, async (p) => {
          const detalle = await abrirMesa(p, plan.mesas[m]);
          await boton(detalle, 'Mesa limpia').click();
          await boton(dialogo(p), 'Sí, está limpia').waitFor();
          await revisar(p, 'personal: mesa limpia', mesero.quien);
          await boton(dialogo(p), 'Sí, está limpia').click();
          await irAMesas(p);
          await boton(p, `Mesa ${plan.mesas[m]}, Libre`).waitFor();
        });
      }
    }));
    await de(toma, 'ver que la mesa se cerró', async (p) => {
      await p.getByRole('heading', { name: 'La mesa se cerró' }).waitFor();
      await revisar(p, 'comensal: mesa cerrada', toma.quien);
    });
    await de(duena, 'ver en Pedidos las mesas libres', async (p) => {
      const volver = boton(p, '← Mesas');
      if (await volver.isVisible()) await volver.click();
      for (const n of [...plan.mesas, plan.llena]) await boton(p, `Mesa ${n}, Libre`).waitFor();
    });
    comprobar(
      'las cuatro mesas (y la que se llenó) quedaron libres',
      sql(`select count(*) from sesion_grupal where estado in ('activa','lista_para_enviar','cuenta_cerrada','pagada')`) === '0',
      'quedan sesiones vivas',
    );

    // ── La cuenta contra la base (AC-46.2) ──
    empezar('la cuenta contra la base');
    const ids = comensales.map((c) => `'${c.miembro}'`).join(',');
    const enComandas = filas(
      sql(`select o.miembro_id || '|' || p.nombre || '|' || sum(i.cantidad) from item_orden i
            join orden_personal o on o.id = i.orden_id join comanda_orden co on co.orden_id = o.id join platillo p on p.id = i.platillo_id
            where i.estado = 'vigente' and o.miembro_id in (${ids}) group by o.miembro_id, p.nombre`),
    );
    const enLaBase = new Map(enComandas.map(([m, p, n]) => [`${m}|${p}`, Number(n)]));
    const enLosTelefonos = new Map();
    for (const c of comensales) {
      for (const orden of c.confirmado) {
        for (const [nombre, n] of Object.entries(orden)) enLosTelefonos.set(`${c.miembro}|${nombre}`, (enLosTelefonos.get(`${c.miembro}|${nombre}`) ?? 0) + n);
      }
    }
    const repetidas = sql(`select count(*) from (select orden_id from comanda_orden group by orden_id having count(*) > 1) x`);
    const sueltos = sql(`select count(*) from item_orden i join orden_personal o on o.id = i.orden_id
                          where i.estado = 'vigente' and o.miembro_id in (${ids}) and not exists (select 1 from comanda_orden co where co.orden_id = o.id)`);
    const piezasEsperadas = comensales.reduce((a, c) => a + c.ronda1.length + c.ronda2.length, 0);
    const platos = compararPlatillos({ confirmados: enLosTelefonos, enComandas: enLaBase, esperadas: piezasEsperadas });
    const descuadres = platos.distintos.map(({ clave, telefono, comandas }) => {
      const [miembro, nombre] = clave.split('|');
      const c = comensales.find((x) => x.miembro === miembro);
      return `${c.quien}: ${nombre} — el teléfono confirmó ${telefono}, las comandas tienen ${comandas} · captura ${vigia.capturar(c.pagina, `comanda-${c.quien}`)}`;
    });
    comprobar(
      `cada platillo confirmado en un teléfono está en una comanda, una sola vez (${platos.piezas} piezas)`,
      platos.bien && repetidas === '0' && sueltos === '0',
      [...descuadres, repetidas !== '0' && `${repetidas} órdenes en dos comandas`, sueltos !== '0' && `${sueltos} platillos confirmados fuera de toda comanda`, platos.piezas !== piezasEsperadas && `se pidieron ${piezasEsperadas} piezas`].filter(Boolean).join('; '),
    );
    // Lo que quedó en la base de cada cuenta validada: mesa, consumo (su parte de los platillos vigentes) y propina.
    const cuentas = new Map(
      filas(
        sql(`select ms.id || '|' || m.numero || '|' || coalesce(sum(round(i.subtotal * 100) * rc.parte_pb / 10000), 0)::bigint || '|' || ms.propina_centavos
              from miembro_sesion ms join sesion_grupal s on s.id = ms.sesion_id join mesa m on m.id = s.mesa_id
              left join reparto_cargo rc on rc.miembro_id = ms.id
              left join item_orden i on i.id = rc.item_id and i.estado = 'vigente'
              where ms.id in (${ids}) and ms.pago_validado_en is not null group by ms.id, m.numero`),
      ).map(([id, numero, consumo, propina]) => [id, { numero: Number(numero), consumo: Number(consumo), propina: Number(propina) }]),
    );
    const cobrado = new Map([...cuentas].map(([id, c]) => [id, c.consumo + c.propina]));
    const cobros = compararCobros({ antes, vistos: new Map([...visto].map(([id, v]) => [id, v.centavos])), cobrados: cobrado, cuentas: 11 });
    const vio = (n) => (n === null ? 'nada' : pesos(n));
    const otros = cobros.distintos.map((d) => {
      const c = comensales.find((x) => x.miembro === d.persona);
      return `${c.quien} vio ${vio(d.antes)} antes de pagar y ${vio(d.visto)} después; se cobró ${vio(d.cobrado)} · captura ${vigia.capturar(c.pagina, `cobro-${c.quien}`)}`;
    });
    comprobar('lo cobrado en cada cuenta es lo que esa persona vio antes de pagar y lo que ve después (11 cuentas)', cobros.bien, [...otros, `${cobrado.size} cuentas cobradas`].join('; '));

    const enCadaMesa = new Map(
      filas(
        sql(`select m.numero || '|' || coalesce(sum(round(i.subtotal * 100)), 0)::bigint from comanda c
              join comanda_orden co on co.comanda_id = c.id join item_orden i on i.orden_id = co.orden_id and i.estado = 'vigente'
              join sesion_grupal s on s.id = c.sesion_id join mesa m on m.id = s.mesa_id
              where s.id in (select sesion_id from miembro_sesion where id in (${ids})) group by m.numero`),
      ).map(([numero, centavos]) => [Number(numero), Number(centavos)]),
    );
    const consumo = compararConsumo({
      mesas: plan.mesas.map((numero) => ({ mesa: numero, enComandas: enCadaMesa.get(numero) ?? 0, cobrado: [...cuentas.values()].filter((c) => c.numero === numero).reduce((a, c) => a + c.consumo, 0) })),
      cuantas: 4,
    });
    comprobar(
      'en cada mesa, lo cobrado sin propina es la suma de los platillos de sus comandas',
      consumo.bien,
      consumo.descuadres.map((d) => `mesa ${d.mesa}: en comandas ${pesos(d.enComandas)}, cobrado ${pesos(d.cobrado)} — ${d.falta > 0 ? 'faltan' : 'sobran'} ${pesos(Math.abs(d.falta))}`).join('; '),
    );
    const propinas = compararPropinas({
      elegidas: new Map(comensales.filter((c) => c.id !== deja.id).map((c) => [c.miembro, propinaDelPlan(c.propina, cuentas.get(c.miembro)?.consumo ?? 0)])),
      cobradas: new Map([...cuentas].map(([id, c]) => [id, c.propina])),
      cuentas: 11,
    });
    comprobar(
      'la propina que quedó en cada cuenta es la que esa persona eligió',
      propinas.bien,
      propinas.distintos.map((d) => `${comensales.find((c) => c.miembro === d.persona).quien} eligió ${vio(d.elegida)} y quedó ${vio(d.cobrada)}`).join('; '),
    );

    const deQueSesion = (tabla) => new Map(filas(sql(`select id || '|' || sesion_id from ${tabla}`)));
    const recibidas = (await Promise.all(lecturas)).filter(Boolean);
    const vistas = compararVistas({
      lecturas: recibidas,
      miembros: deQueSesion('miembro_sesion'),
      comandas: deQueSesion('comanda'),
      telefonos: new Map(comensales.map((c) => [c.quien, { numero: c.numero, propios: c.lugares ?? [], companeros: deLaMesa(c.mesa).map((x) => x.miembro) }])),
    });
    comprobar(
      `cada teléfono recibió sólo lo de su mesa (${recibidas.length} respuestas de GET /p/sesion; ${lecturas.length - recibidas.length} sin cuerpo)`,
      vistas.bien,
      [
        ...vistas.ajenas.map((a) => `${a.quien}: ${a.fallos.join(', ')}${a.veces > 1 ? ` ×${a.veces}` : ''} · captura ${vigia.capturar(comensales.find((c) => c.quien === a.quien).pagina, `mesa-ajena-${a.quien}`)}`),
        ...vistas.sinComprobar.map((quien) => `${quien}: ninguna respuesta con sus compañeros, no se comprobó`),
      ].join('; '),
    );
    const sinTerminar = sql(`select count(*) from comanda where estado in ('abierta', 'atendida')`);
    const total = sql(`select count(*) from comanda c join sesion_grupal s on s.id = c.sesion_id join mesa m on m.id = s.mesa_id where m.numero in (${plan.mesas.join(',')})`);
    comprobar('no quedó ninguna comanda a medias (8 comandas)', sinTerminar === '0' && total === '8', `${sinTerminar} sin terminar de ${total}`);
    decir(`  Duración: ${Math.round((Date.now() - inicio) / 1000)} s.`);
  } catch (error) {
    fallos.push('la noche se detuvo');
    decir(`✗ La noche se detuvo ${error.noche ? '' : `en «${vigia.pasoActual()}» `}— ${error.message}`);
    decir(`  Para repetirla: node frontend/scripts/noche.mjs --semilla ${semilla}`);
  }

  // ── Lo que se miró mientras tanto (se dice también si la noche se detuvo) ──
  vigia.paso('el final');
  const { sobran, faltan, vistos, deServidor, capturas } = await vigia.revisar();
  const registroDelServidor = servidor ? erroresDelRegistro(readFileSync(join(dirname(servidor.dist), 'uvicorn.log'), 'utf8')) : ['no hubo servidor'];
  if (navegador) await navegador.close().catch(() => {});
  frente?.cerrar();
  await servidor?.detener();

  decir('▶ errores y accesibilidad');
  for (const linea of vistos) decir(`  · declarado y ocurrido: ${linea}`);
  comprobar('ningún error del servidor (ni un 5xx ni un error en su registro)', deServidor === 0 && registroDelServidor.length === 0, `${deServidor} respuestas 5xx; registro: ${registroDelServidor.slice(0, 3).join(' | ')}`);
  comprobar('cada tropiezo dio los errores declarados, las veces declaradas', faltan.length === 0, faltan.join(' | '));
  comprobar('ningún error de consola, de red ni de página que no viniera de lo declarado', sobran.length === 0, `${sobran.length}:\n      ${sobran.join('\n      ')}`);
  for (const linea of conocidos) decir(`  · ${linea}`);
  decir(`  Textos con el contraste revisado: ${textos().map(([p, n]) => `${p} ${n}`).join(' · ')}`);
  const sinVisitar = PANTALLAS.filter((p) => !pantallas().includes(p));
  comprobar(
    `sin problemas graves de accesibilidad en las ${pantallas().length} pantallas visitadas`,
    graves.length === 0 && sinVisitar.length === 0,
    [...graves, sinVisitar.length > 0 && `sin visitar: ${sinVisitar.join(', ')}`].filter(Boolean).join('\n      '),
  );
  const bajar = arreglados();
  comprobar('lo anotado como conocido sigue en su tope', bajar.length === 0, bajar.join('\n      '));

  // ── Lo que se guarda (AC-46.10) ──
  decir(`  Acciones pedidas: ${acciones.length} · huella ${huella(acciones)} (la misma semilla da la misma)`);
  writeFileSync(join(salida, 'acciones.txt'), `${acciones.map((a) => limpio(a)).join('\n')}\n`);
  writeFileSync(join(salida, 'noche.log'), `${registro.join('\n')}\n`);
  const guardados = readdirSync(salida);
  const hallado = [];
  for (const nombre of guardados) {
    if (nombre.endsWith('.png')) continue;
    const texto = readFileSync(join(salida, nombre), 'utf8');
    hallado.push(...loQueNoDebeSalir(texto, codigos).map((h) => `${nombre}: ${h}`));
    // `limpio` conoce las cifras, los códigos y los pases que se usaron en esta corrida: nada de eso puede estar.
    if (limpio(texto) !== texto) hallado.push(`${nombre}: algo secreto sin tachar`);
    hallado.push(...aparatosYPinesEnClaro(texto, codigosDeAparato).map((h) => `${nombre}: ${h}`));
  }
  comprobar(`lo guardado (${guardados.length} archivos, ${capturas.length} capturas) no lleva códigos, cifras, PIN ni pases`, hallado.length === 0, hallado.join('; '));
  resumirMotor(corridos, PASOS);
  if (fallos.length > 0) process.exitCode = 1;
  decir(fallos.length === 0 && !process.exitCode ? 'La noche salió en verde.' : `ROJO (${fallos.length} fallo(s)) · semilla ${semilla}`);
  decir(`Guardado en ${salida}`);
  writeFileSync(join(salida, 'noche.log'), `${registro.join('\n')}\n`);
  clearTimeout(plazo);
}

await noche();
process.exit(process.exitCode ?? 0);
