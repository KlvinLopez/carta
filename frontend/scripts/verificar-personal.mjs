#!/usr/bin/env node
/**
 * Verificación de la app del personal (T-3.16: ciclo, solicitudes, correcciones y aviso de la mesa por limpiar; T-3.29:
 * el aparato sin autorizar) en un Chromium real contra uvicorn con DOS workers. **No corre en la CI**: se corre a mano antes del PR.
 *
 *   npm --prefix frontend run build
 *   uv run python scripts/seed.py                       # «La Ceiba» recién sembrada: 8 mesas, PIN de desarrollo 1234
 *   uv run uvicorn <app> --port 8000 --workers 2   # con el verificador de Firebase sustituido (ver abajo)
 *   node frontend/scripts/verificar-personal.mjs [origen]  # por omisión http://localhost:8000
 *
 * Desde T-3.27 `/staff` no entra sin un aparato autorizado, y autorizarlo es cosa del dueño (Firebase): contra un
 * servidor de desarrollo hay que arrancar uvicorn con una aplicación que sustituya `obtener_verificador` por uno que
 * acepte el token de `TOKEN_DUENO` (por omisión `token-de-desarrollo`) como el operador de la semilla
 * (`dev-operador-la-ceiba`), igual que hace `tests/conftest.py`. Ese módulo no vive en el repositorio.
 *
 * Necesita `psql` y `DATABASE_URL_SYNC` (códigos de las mesas y estado final). Los comensales son peticiones HTTP
 * con su propio pase; el personal (Marisol, capitana) es el navegador. **El código de mesa es una credencial y el PIN
 * sólo vale en desarrollo: nada de eso se imprime.** Sólo contra localhost (crea comensales y cierra mesas).
 *
 * Una línea `ok` o `FALLO` por paso; código 0 sólo si todos pasan:
 *   A. cerrar cuentas → validar los dos pagos → mesa limpia (la mesa queda libre en la base);
 *   B. cerrar la entrada, una solicitud con alias, «1 solicitud» en la lista y aprobarla (entra a la mesa);
 *   C. mandar la ronda y cancelar un ítem antes de la cocina (queda «cancelado»);
 *   D. aviso de la mesa por limpiar: una sola vez, arriba, y «mesa limpia» lo quita;
 *   E. otro aparato sin autorizar: aviso con código y QR, sin nombres ni teclado; el dueño lo aprueba por la API y el
 *      aparato pasa solo a la lista de nombres (AC-41.1, AC-41.2);
 *   F. el dueño da de baja ese aparato con la persona dentro: vuelve al aviso (AC-41.5), el primero sigue operando.
 *
 * El primer aparato (el que corre A–D) se autoriza igual antes de A, sin contar como paso.
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ORIGEN = (process.argv.find((a) => /^https?:/.test(a)) ?? 'http://localhost:8000').replace(/\/$/, '');
if (!/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(ORIGEN)) {
  console.error('verificar-personal.mjs sólo corre contra http://localhost o http://127.0.0.1.');
  process.exit(1);
}
const SLUG = 'la-ceiba';
const TOKEN_DUENO = process.env.TOKEN_DUENO ?? 'token-de-desarrollo';
const CODIGO = /[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}/;
const PIN = '1234';
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const codigos = [];
const limpio = (t) => {
  let s = String(t);
  for (const c of codigos) for (const f of [c, encodeURIComponent(c)]) s = s.split(f).join('<codigo>');
  return s;
};
const resultados = [];
const anotar = (nombre, bien, detalle = '') => {
  resultados.push(bien);
  console.log(limpio(`${bien ? 'ok' : 'FALLO'} — ${nombre}${!bien && detalle ? ` (${detalle})` : ''}`));
};

function psql(sql) {
  const url = process.env.DATABASE_URL_SYNC;
  if (!url) throw new Error('Falta DATABASE_URL_SYNC.');
  try {
    return execFileSync('psql', [url, '-Atq', '-c', sql], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    throw new Error('psql falló (revisa DATABASE_URL_SYNC y que la base esté arriba).');
  }
}

/** Un comensal: peticiones HTTP con su pase (cookie `carta_invitado`). */
class Comensal {
  constructor() {
    this.cookies = new Map();
  }
  async pedir(metodo, ruta, cuerpo, cabeceras = {}) {
    const r = await fetch(`${ORIGEN}/api/v1/p${ruta}`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', Cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...cabeceras },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    for (const c of r.headers.getSetCookie?.() ?? []) {
      const [par] = c.split(';');
      const i = par.indexOf('=');
      this.cookies.set(par.slice(0, i), par.slice(i + 1));
    }
    let datos = null;
    try {
      datos = await r.json();
    } catch {
      // sin cuerpo
    }
    return { estado: r.status, datos };
  }
  entrar(codigo, alias) {
    return this.pedir('POST', '/sesion/entrar', { codigo_mesa: codigo, ...(alias ? { alias } : {}) });
  }
  agregar(platilloId, cantidad = 1) {
    return this.pedir('POST', '/orden/items', { platillo_id: platilloId, cantidad });
  }
  confirmar() {
    return this.pedir('POST', '/orden/confirmar', undefined, { 'Idempotency-Key': crypto.randomUUID() });
  }
  cerrarCuenta() {
    return this.pedir('POST', '/cuenta/cerrar', { propina_centavos: null, pendientes: null });
  }
}

/** La API del dueño (`/admin`, sólo el propietario): con el verificador sustituido, el token de desarrollo basta. */
async function admin(metodo, ruta, cuerpo) {
  const r = await fetch(`${ORIGEN}/api/v1/admin${ruta}`, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN_DUENO}` },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  let datos = null;
  try {
    datos = await r.json();
  } catch {
    // sin cuerpo
  }
  return { estado: r.status, datos };
}

/** Lo que el dueño hace en su panel: escribe el código que ve en el aparato y le pone nombre. */
async function aprobarEnElPanel(pagina, rid, nombre) {
  await pagina.getByRole('img', { name: /^Código QR de / }).waitFor({ timeout: 8000 });
  const codigo = (await pagina.locator('body').innerText()).match(CODIGO)?.[0];
  if (!codigo) throw new Error('El aviso no mostró un código.');
  codigos.push(codigo);
  const r = await admin('POST', `/restaurantes/${rid}/aparatos`, { codigo, nombre });
  if (r.estado !== 201 && r.estado !== 200) throw new Error(`El dueño no pudo aprobar el código (HTTP ${r.estado}).`);
  return r.datos;
}

async function main() {
  const filas = psql(
    `select m.numero || '|' || m.codigo_publico from mesa m join restaurante r on r.id = m.restaurante_id left join sesion_grupal s on s.mesa_id = m.id and s.estado <> 'cerrada' where r.slug = '${SLUG}' and m.activa and s.id is null order by m.numero limit 4`,
  )
    .split('\n')
    .filter(Boolean)
    .map((f) => f.split('|'));
  if (filas.length < 4) throw new Error('Hacen falta 4 mesas libres de «La Ceiba»: corre `uv run python scripts/seed.py`.');
  codigos.push(...filas.map((f) => f[1]));
  const [[nA, cA], [nB, cB], [nC, cC], [nD, cD]] = filas;
  const menu = await (await fetch(`${ORIGEN}/api/v1/p/menu/${SLUG}`)).json();
  const platillo = menu.categorias.flatMap((c) => c.platillos).find((p) => p.disponible !== false).id;

  const rid = psql(`select id from restaurante where slug = '${SLUG}'`);
  const navegador = await chromium.launch();
  const pagina = await (await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 820, height: 1180 } })).newPage();
  const tarjeta = (n) => pagina.getByRole('button', { name: new RegExp(`^Mesa ${n},`) });
  try {
    // La tablet de la barra: sin aparato autorizado, el dueño la aprueba y pasa a la lista de nombres.
    await pagina.goto(`${ORIGEN}/staff/${SLUG}`);
    await aprobarEnElPanel(pagina, rid, 'Tablet de la barra');
    await pagina.getByRole('heading', { name: '¿Quién eres?' }).waitFor({ timeout: 15_000 });
    await pagina.getByRole('button', { name: 'Entrar como Marisol' }).click();
    for (const d of PIN) await pagina.getByRole('button', { name: d, exact: true }).click();
    await pagina.getByRole('button', { name: 'Entrar', exact: true }).click();
    await pagina.getByRole('heading', { name: 'Mesas' }).waitFor();

    // A. Cerrar cuentas → validar pagos → mesa limpia.
    const a1 = new Comensal();
    const a2 = new Comensal();
    await a1.entrar(cA);
    await a2.entrar(cA);
    await a1.agregar(platillo);
    await a2.agregar(platillo, 2);
    await a1.confirmar();
    await a2.confirmar();
    await tarjeta(nA).click();
    await pagina.getByRole('heading', { name: `Mesa ${nA}` }).waitFor();
    await pagina.getByRole('button', { name: 'Atender', exact: true }).click();
    await pagina.getByRole('button', { name: 'Servida', exact: true }).click();
    await pagina.getByRole('button', { name: 'Cerrar todas las cuentas' }).click();
    await pagina.getByRole('button', { name: 'Cerrar todas', exact: true }).click();
    await pagina.getByText('Cuenta cerrada', { exact: true }).first().waitFor({ timeout: 8000 });
    for (let i = 1; i <= 2; i++) {
      // El alias de quien entra por el QR lo pone el servidor («Comensal N»): se valida el primero que quede.
      await pagina.getByRole('button', { name: /^Validar el pago de / }).first().click();
      await pagina.getByRole('button', { name: /^Sí, cobré/ }).click();
      await pagina.getByText(/Pagada · Marisol/).nth(i - 1).waitFor({ timeout: 8000 });
    }
    await pagina.getByRole('button', { name: 'Mesa limpia' }).click();
    await pagina.getByRole('button', { name: 'Sí, está limpia' }).click();
    await pagina.getByText('Libre', { exact: true }).first().waitFor({ timeout: 8000 });
    const viva = psql(`select count(*) from sesion_grupal s join mesa m on m.id = s.mesa_id where m.numero = ${nA} and s.estado <> 'cerrada' and m.codigo_publico = '${cA}'`);
    anotar('A. cerrar cuentas → validar pagos (a nombre de Marisol) → mesa limpia deja la mesa libre', viva === '0', `sesiones vivas: ${viva}`);

    // B. Entrada cerrada y una solicitud.
    await pagina.goto(`${ORIGEN}/staff/${SLUG}`);
    const b1 = new Comensal();
    await b1.entrar(cB);
    await pagina.getByRole('heading', { name: 'Mesas' }).waitFor();
    await tarjeta(nB).click();
    await pagina.getByRole('heading', { name: `Mesa ${nB}` }).waitFor();
    await pagina.getByRole('button', { name: 'Cerrar la entrada' }).click();
    await pagina.getByRole('button', { name: 'Abrir la entrada' }).waitFor({ timeout: 8000 });
    const b2 = new Comensal();
    const sol = await b2.entrar(cB, 'Mateo');
    await pagina.getByRole('heading', { name: '1 solicitud' }).waitFor({ timeout: 8000 });
    await pagina.getByRole('button', { name: 'Aprobar a Mateo' }).click();
    await pagina.getByLabel('Comensal Mateo').waitFor({ timeout: 8000 });
    const miembros = psql(`select count(*) from miembro_sesion ms join sesion_grupal s on s.id = ms.sesion_id join mesa m on m.id = s.mesa_id where m.numero = ${nB} and s.estado <> 'cerrada' and ms.estado <> 'retirado'`);
    anotar('B. cerrar la entrada, solicitud de Mateo (202) y aprobarla lo mete a la mesa', sol.estado === 202 && miembros === '2', `entrar ${sol.estado}, miembros ${miembros}`);

    // C. Mandar la ronda y cancelar un ítem antes de la cocina.
    const c1 = new Comensal();
    const c2 = new Comensal();
    await c1.entrar(cC);
    await c2.entrar(cC);
    await c1.agregar(platillo);
    await c1.confirmar();
    await pagina.goto(`${ORIGEN}/staff/${SLUG}`);
    await tarjeta(nC).click();
    await pagina.getByRole('heading', { name: `Mesa ${nC}` }).waitFor();
    await pagina.getByRole('button', { name: 'Mandar la ronda' }).click();
    await pagina.getByLabel('Comanda 1').waitFor({ timeout: 8000 });
    await pagina.getByRole('button', { name: /^Cancelar .* de / }).click();
    await pagina.getByRole('button', { name: 'Cancelar el platillo' }).click();
    await pagina.getByText('(cancelado)').waitFor({ timeout: 8000 });
    anotar('C. mandar la ronda y cancelar un ítem antes de la cocina lo deja «cancelado»', true);

    // D. Aviso de la mesa por limpiar.
    const d1 = new Comensal();
    await d1.entrar(cD);
    await d1.agregar(platillo);
    await d1.confirmar();
    await d1.cerrarCuenta();
    await pagina.goto(`${ORIGEN}/staff/${SLUG}/mesa/${psql(`select id from mesa where numero = ${nD} and codigo_publico = '${cD}'`)}`);
    await pagina.getByRole('heading', { name: `Mesa ${nD}` }).waitFor();
    await pagina.getByRole('button', { name: 'Atender', exact: true }).click(); // la comanda
    await pagina.getByRole('button', { name: 'Servida', exact: true }).click();
    await pagina.getByRole('button', { name: /^Validar el pago de / }).click();
    await pagina.getByRole('button', { name: /^Sí, cobré/ }).click();
    await pagina.getByText('Pagada', { exact: true }).first().waitFor({ timeout: 8000 });
    const nuevo = await new Comensal().entrar(cD);
    await pagina.getByRole('link', { name: '← Mesas' }).or(pagina.getByRole('button', { name: '← Mesas' })).click();
    const aviso = `Mesa ${nD}: alguien quiere sentarse. Márcala limpia`;
    // El texto del aviso existe también en el detalle: se espera a estar en la lista (su botón sólo existe ahí) y se cuenta después.
    const irALaMesa = pagina.getByRole('button', { name: `Ir a la mesa ${nD} para marcarla limpia` });
    await irALaMesa.waitFor({ timeout: 8000 });
    await pagina.getByText(aviso).first().waitFor({ timeout: 8000 });
    const veces = await pagina.getByText(aviso).count();
    await irALaMesa.click();
    await pagina.getByRole('button', { name: 'Mesa limpia' }).first().click();
    await pagina.getByRole('button', { name: 'Sí, está limpia' }).click();
    await pagina.getByText('Libre', { exact: true }).first().waitFor({ timeout: 8000 });
    const quedan = await pagina.getByText(aviso).count();
    anotar('D. el escaneo de la mesa pagada (409) deja un solo aviso arriba y «mesa limpia» lo quita', nuevo.estado === 409 && veces === 1 && quedan === 0, `entrar ${nuevo.estado}, veces ${veces}, quedan ${quedan}`);

    // E. Otro aparato (el teléfono de un mesero): sin autorizar no ve nombres; al aprobarlo pasa solo a la lista.
    const otro = await (await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 375, height: 667 } })).newPage();
    await otro.goto(`${ORIGEN}/staff/${SLUG}`);
    await otro.getByRole('heading', { name: 'Este aparato no está autorizado' }).waitFor({ timeout: 8000 });
    await otro.getByRole('img', { name: /^Código QR de / }).waitFor({ timeout: 8000 });
    const textoAviso = await otro.locator('body').innerText();
    const sinNombres = !/Marisol|Ernesto|¿Quién eres\?/.test(textoAviso) && !/La Ceiba/.test(textoAviso);
    const aparato = await aprobarEnElPanel(otro, rid, 'Teléfono de Marisol');
    const lista = await otro.getByRole('heading', { name: '¿Quién eres?' }).waitFor({ timeout: 15_000 }).then(() => true, () => false);
    anotar('E. aparato sin autorizar: aviso con código y QR sin nombres; al aprobarlo pasa solo a la lista de nombres', sinNombres && lista, `sin nombres ${sinNombres}, lista ${lista}`);

    // F. Dentro con su PIN; el dueño da de baja el aparato: vuelve al aviso. La tablet de la barra sigue operando.
    await otro.getByRole('button', { name: 'Entrar como Marisol' }).click();
    for (const d of PIN) await otro.getByRole('button', { name: d, exact: true }).click();
    await otro.getByRole('button', { name: 'Entrar', exact: true }).click();
    await otro.getByRole('heading', { name: 'Mesas' }).waitFor({ timeout: 8000 });
    const baja = await admin('POST', `/restaurantes/${rid}/aparatos/${aparato.id}/baja`);
    const vuelve = await otro.getByRole('heading', { name: 'Este aparato no está autorizado' }).waitFor({ timeout: 15_000 }).then(() => true, () => false);
    const sinPin = (await otro.getByRole('button', { name: 'Entrar', exact: true }).count()) === 0;
    await pagina.goto(`${ORIGEN}/staff/${SLUG}`);
    const sigue = await pagina.getByRole('heading', { name: 'Mesas' }).waitFor({ timeout: 8000 }).then(() => true, () => false);
    anotar('F. la baja del aparato con la persona dentro la devuelve al aviso; la otra tablet sigue en las mesas', baja.estado < 300 && vuelve && sinPin && sigue, `baja ${baja.estado}, aviso ${vuelve}, sin PIN ${sinPin}, otra tablet ${sigue}`);
  } catch (error) {
    if (process.env.VERBOSO) console.log(limpio(await pagina.locator('body').innerText().catch(() => '')).slice(0, 1500));
    anotar('guion interrumpido', false, limpio(error.message).split('\n').slice(0, 4).join(' '));
  } finally {
    await navegador.close();
  }
  const fallos = resultados.filter((r) => !r).length;
  console.log(`${resultados.length - fallos} de ${resultados.length} pasos ok`);
  process.exit(fallos === 0 && resultados.length === 6 ? 0 : 1);
}
await main().catch((e) => {
  console.error(limpio(e.message));
  process.exit(1);
});
