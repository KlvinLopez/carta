#!/usr/bin/env node
/**
 * Verificación del cliente del canal de avisos (T-3.21, ADR-018) en un Chromium real contra uvicorn con DOS
 * workers. Corre en la CI (`verificar-todo.mjs`) y a mano.
 *
 *   npm --prefix frontend run build
 *   node frontend/scripts/verificar-eventos.mjs
 *
 * Prepara su propio servidor (base nueva, semilla y uvicorn con dos workers: `comun.mjs`) y abre una mesa por
 * comprobación. En WebKit (`MOTOR=webkit`, T-4.51) las pestañas que simulan respuestas van **sin** *service worker*
 * (`page.route` no ve las peticiones de una página que él controla) y el 304 de la 3 lo contesta el frente, porque
 * WebKit no deja simularlo. Desde la Spec 004 cada comensal entra como una persona: escanea (ve el menú), el personal le da la
 * entrada y teclea las seis cifras. **Nada de eso se imprime.**
 *
 * Imprime una línea `ok` por comprobación y sale con 0 sólo si todas pasan:
 *   1. un `cambio` provoca una sola lectura con `If-None-Match`;
 *   2. un `hola` con la misma versión no provoca ninguna lectura;
 *   3. una lectura que cae en el otro worker con el ETag viejo se repite una vez;
 *   4. tres fallos pasan al modo degradado con el intervalo de la fase (3 s armando) y un intento por minuto;
 *   5. un 403 de la ruta de eventos deja la mesa funcionando;
 *   6. un 410 detiene la línea sin bucle;
 *   7. al ocultar la página no queda línea, petición ni temporizador del canal;
 *   8. al volver, una lectura inmediata;
 *   9. la línea no pasa por el service worker;
 *  10. la línea sale con `Sec-Fetch-Site: same-origin` y `Sec-Fetch-Mode: cors` (si no, T-3.20 responde 403);
 *  11. (T-4.34) al liberar la mesa el personal, la línea manda `fin`, la pantalla dice «La mesa se cerró» y no queda
 *      línea ni lectura.
 *  12. (T-4.45, AC-34.6) «Cambiarme a esta mesa» con las cifras: una sola entrada, sin «salir», las dos mesas se enteran y una copia
 *      del pase de antes ya no vale por el nuevo;
 *  13. la mesa nueva está completa: la pantalla dice cuál, «Seguir en la mesa N» vuelve a la suya y su orden sigue confirmada;
 *  14. con la mesa completa, quien escribe unas cifras buenas desde el menú lo lee en la misma hoja, que sigue abierta con
 *      ellas, y al cerrarla conserva «Unirme» (T-4.45);
 *  15. el servidor hace el cambio y la respuesta se pierde: la pantalla no afirma nada, repite el mismo intento sola y
 *      recoge la misma entrada, sin gastar otro lugar de la llave;
 *  16. tres minutos sin respuesta (el reloj de la página, adelantado): deja de repetir, tampoco con `online`, y «Ver mi
 *      mesa» lleva a la de antes si el cambio no se hizo y a la nueva si sí.
 *  17. (T-4.87, AC-40.2) con el otro worker 700 ms atrasado y contestando todas las lecturas, un cambio se ve en menos de
 *      5 s y con dos lecturas como mucho. Antes, la lectura y su repetición caían en él y se veía a los 25 s;
 *  18. lo mismo al volver a la app: el cambio pasó con la página oculta y es el `hola` de la línea nueva quien lo dice.
 *  19. (T-4.89, AC-40.13) la línea se queda callada después de un latido, sin que nadie la cierre: el cambio se ve en menos de
 *      60 s, con una lectura, y la pantalla de control, la misma sin el plazo del silencio, no se entera;
 *  20. y en ese mismo rato, el teléfono de la línea sana lo ve enseguida, con una lectura y sin abrir otra línea.
 * Las comprobaciones 1–3 necesitan la ruta real (`GET /p/sesion/eventos`, T-3.20). Si la ruta aún responde el
 * 404 del contrato salen como `pendiente` y el guion termina con código 2 (no es éxito). Cualquier fallo: código 1.
 */
import {
  BARRA,
  abrirIntermediario,
  abrirNavegador,
  arrancarAtrasada,
  callarTrasUnLatido,
  ComensalHttp,
  decir,
  desviarLecturas,
  enSuMemoria,
  esperar as espera,
  esperarA,
  irALaMesa,
  pedir,
  PersonalDeGuion,
  prepararServidor,
  resumirMotor,
  sinEnterarse,
  sinPlazoDeSilencio,
  unirseEnPantalla,
  WEBKIT,
} from './comun.mjs';

const RUTA_LINEA = '/api/v1/p/sesion/eventos';
const RUTA_ESTADO = '/api/v1/p/sesion';
let ORIGEN = '';
let servidor;
let personal;

const resultados = [];
function anotar(nombre, estado, detalle = '') {
  resultados.push({ nombre, estado });
  const marca = { ok: 'ok', fallo: 'FALLO', pendiente: 'pendiente' }[estado];
  decir(`${marca} — ${nombre}${detalle ? ` (${detalle})` : ''}`);
}
/** Cuántos pasos corre este guion, corridos más saltados: si no salen éstos, está en rojo. Quien añade uno, cambia el número. */
const PASOS = 20;
const comprobar = (nombre, condicion, detalle = '') => anotar(nombre, condicion ? 'ok' : 'fallo', condicion ? '' : detalle);

/**
 * Antes de cargar la app: cuenta las líneas (`EventSource`) y los temporizadores pendientes, para saber qué
 * queda vivo con la página oculta. Sólo observa; no cambia el comportamiento.
 */
function instrumentar() {
  const ES = window.EventSource;
  window.__lineas = [];
  window.__fines = [];
  window.EventSource = class extends ES {
    constructor(url, opciones) {
      super(url, opciones);
      window.__lineas.push(this);
      this.addEventListener('fin', (e) => window.__fines.push(e.data));
    }
  };
  const pendientes = new Map();
  window.__temporizadores = pendientes;
  const st = window.setTimeout.bind(window);
  const ct = window.clearTimeout.bind(window);
  window.setTimeout = (fn, ms, ...args) => {
    const id = st(
      (...x) => {
        pendientes.delete(id);
        if (typeof fn === 'function') fn(...x);
      },
      ms,
      ...args,
    );
    pendientes.set(id, { ms: Number(ms) || 0, en: performance.now() });
    return id;
  };
  window.clearTimeout = (id) => {
    pendientes.delete(id);
    ct(id);
  };
  const si = window.setInterval.bind(window);
  const ci = window.clearInterval.bind(window);
  window.__intervalos = new Set();
  window.setInterval = (fn, ms, ...args) => {
    const id = si(fn, ms, ...args);
    window.__intervalos.add(id);
    return id;
  };
  window.clearInterval = (id) => {
    window.__intervalos.delete(id);
    ci(id);
  };
  window.__ocultar = (oculto) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => oculto });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (oculto ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  };
}

/** Una pestaña de comensal en su mesa (escanea, teclea las cifras y va a la bienvenida), con lo que pide a la API. */
async function abrirMesa(navegador, mesa, { rutas, bienvenida = true, sinWorker = false, origen = ORIGEN, preparar } = {}) {
  // En WebKit `page.route` no ve lo que pide una página controlada por el service worker: quien simula va sin él.
  const serviceWorkers = WEBKIT && (rutas || sinWorker) ? 'block' : 'allow';
  const contexto = await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 }, locale: 'es-MX', serviceWorkers });
  await contexto.addInitScript(instrumentar);
  await preparar?.(contexto);
  const pagina = await contexto.newPage();
  const peticiones = [];
  const respuestasLinea = [];
  const cabecerasLinea = [];
  pagina.on('request', (p) => {
    const url = new URL(p.url());
    if (!url.pathname.startsWith('/api/v1/p/')) return;
    peticiones.push({ ruta: url.pathname, metodo: p.method(), etag: p.headers()['if-none-match'] ?? null, t: Date.now() });
  });
  pagina.on('request', async (p) => {
    if (new URL(p.url()).pathname !== RUTA_LINEA) return;
    const h = await p.allHeaders().catch(() => ({}));
    cabecerasLinea.push({ sitio: h['sec-fetch-site'] ?? null, modo: h['sec-fetch-mode'] ?? null });
  });
  pagina.on('response', (r) => {
    if (new URL(r.url()).pathname === RUTA_LINEA) respuestasLinea.push({ estado: r.status(), delWorker: r.fromServiceWorker() });
  });
  await rutas?.(pagina);
  await pagina.goto(`${origen}/m/${mesa.codigo}`);
  const { cifras } = await personal.darEntrada(mesa.numero);
  await unirseEnPantalla(pagina, cifras);
  if (bienvenida) await irALaMesa(pagina);
  const lecturas = (desde = 0) => peticiones.filter((p) => p.ruta === RUTA_ESTADO && p.metodo === 'GET' && p.t >= desde);
  const lineas = (desde = 0) => peticiones.filter((p) => p.ruta === RUTA_LINEA && p.t >= desde);
  const lineaAbierta = () => pagina.evaluate(() => window.__lineas.some((l) => l.readyState === 1));
  return { contexto, pagina, peticiones, respuestasLinea, cabecerasLinea, lecturas, lineas, lineaAbierta };
}

const personas = (pagina, n) => pagina.getByText(`${n} personas en la mesa`).isVisible();
const mediana = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const json = (estado, codigo, mensaje) => ({
  status: estado,
  contentType: 'application/json',
  headers: { 'Cache-Control': 'no-store' },
  body: JSON.stringify({ error: { codigo, mensaje, detalles: {}, request_id: 'verificar-eventos' } }),
});

/** Una petición desde Node, como otro teléfono sin pantalla: va derecha a uvicorn (con HTTPS delante, también). */
const desdeNode = (url, cabeceras, cuerpo) => pedir(url, { metodo: 'POST', puerto: servidor.puerto, cabeceras: { 'Content-Type': 'application/json', ...cabeceras }, cuerpo });

/**
 * El cambio de mesa de punta a punta (AC-34.6), con mesas nuevas: `de` es donde está sentada Ana y `a`, la que escanea.
 * Las dos tienen a otra persona que no ha terminado de pedir, para que ninguna ronda salga antes de tiempo.
 */
async function cambioDeMesa(navegador) {
  const rid = servidor.sql("select id from restaurante where slug = 'la-ceiba'");
  const creadas = await servidor.admin('POST', `/restaurantes/${rid}/mesas`, { cantidad: 2 });
  if (creadas.estado !== 201 && creadas.estado !== 200) throw new Error(`No se pudieron crear las mesas del cambio (HTTP ${creadas.estado}).`);
  const [de, a] = servidor.mesas().slice(-2);
  const platillo = servidor.sql("select p.id from platillo p join restaurante r on r.id = p.restaurante_id where r.slug = 'la-ceiba' and p.activo and p.disponible order by p.nombre limit 1");
  /** Cuántas personas hay en lugar en la mesa y cuántos lugares de llave se han gastado en ella, según la base. */
  const enLaMesa = (mesa) =>
    Number(servidor.sql(`select count(*) from miembro_sesion m join sesion_grupal s on s.id = m.sesion_id join mesa t on t.id = s.mesa_id where t.numero = ${mesa.numero} and t.restaurante_id = '${rid}' and s.estado <> 'cerrada' and m.estado not in ('retirado', 'flotante')`));
  const gastados = (mesa) => Number(servidor.sql(`select coalesce(sum(l.entradas_qr + l.entradas_cifras), 0) from llave_mesa l join mesa t on t.id = l.mesa_id where t.numero = ${mesa.numero} and t.restaurante_id = '${rid}'`));
  const confirmadas = (mesa) =>
    Number(servidor.sql(`select count(*) from orden_personal o join sesion_grupal s on s.id = o.sesion_id join mesa t on t.id = s.mesa_id where t.numero = ${mesa.numero} and t.restaurante_id = '${rid}' and s.estado <> 'cerrada' and o.estado = 'confirmada'`));

  const beto = await abrirMesa(navegador, de); // mira la mesa de la que Ana se va
  const caro = await abrirMesa(navegador, a); // mira la mesa a la que Ana llega
  const ana = await abrirMesa(navegador, de, { sinWorker: true }); // 15 y 16 le simulan respuestas perdidas
  const { pagina } = ana;
  const entradas = () => ana.peticiones.filter((p) => p.ruta === '/api/v1/p/sesion/entrar').length;
  const salidas = () => ana.peticiones.filter((p) => p.ruta === '/api/v1/p/mesa/salir').length;
  const titulo = (nombre) => pagina.getByRole('heading', { name: nombre, exact: true });
  /** Pide y confirma desde su teléfono, sin que la ronda salga (la otra persona no ha confirmado). */
  const pedir = () =>
    pagina.evaluate(async (id) => {
      const enviar = (ruta, cuerpo, extra = {}) => fetch(`/api/v1/p/orden/${ruta}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...extra }, body: cuerpo && JSON.stringify(cuerpo) });
      const r1 = await enviar('items', { platillo_id: id, cantidad: 2 });
      const r2 = await enviar('confirmar', null, { 'Idempotency-Key': crypto.randomUUID() });
      return [r1.status, r2.status];
    }, platillo);
  /** Escanea la otra mesa con el QR y escribe las cifras de su llave: «Ya estás en la mesa N». */
  const escanear = async (mesa, suya) => {
    const { cifras } = await personal.darEntrada(mesa.numero);
    await pagina.goto(`${ORIGEN}/m/${mesa.codigo}`);
    await unirseEnPantalla(pagina, cifras);
    await titulo(`Ya estás en la mesa ${suya.numero} de La Ceiba`).waitFor({ timeout: 15_000 });
  };
  const cambiarme = () => pagina.getByRole('button', { name: 'Cambiarme a esta mesa' }).click();
  /** La cookie del comensal de ese teléfono; vive en memoria y nunca se imprime. */
  const paseDe = async (contexto) => (await contexto.cookies(`${ORIGEN}/api/v1/p/sesion`)).map((c) => `${c.name}=${c.value}`).join('; ');
  const esComensal = async (pase, mesa) => {
    const r = await desdeNode(`${ORIGEN}/api/v1/p/mesa/ver`, { Cookie: pase }, JSON.stringify({ codigo_mesa: mesa.codigo }));
    return r.datos.soy_comensal;
  };
  const yaSentada = () => pagina.getByRole('button', { name: BARRA }).waitFor({ timeout: 15_000 }).then(() => true, () => false);

  // 12. El cambio, con algo confirmado y sin enviar en la mesa que deja.
  await esperarA(() => personas(beto.pagina, 2), { plazo: 8000 });
  const pedido = await pedir();
  await escanear(a, de);
  const [entradasAntes, lugaresAntes] = [entradas(), gastados(a)];
  const deAntes = await paseDe(ana.contexto); // una copia del pase de la mesa que deja
  await cambiarme();
  const dentro = await yaSentada();
  const llegaron = await esperarA(() => personas(caro.pagina, 2), { plazo: 5000 });
  const seFue = await esperarA(async () => !(await personas(beto.pagina, 2)), { plazo: 5000 });
  const base12 = [enLaMesa(de), enLaMesa(a), gastados(a) - lugaresAntes];
  // El pase de antes deja de valer cuando el teléfono lee su mesa con el nuevo (T-4.45), y eso puede ir después de que
  // las otras dos pantallas vean el cambio: se le espera.
  await esperarA(async () => !(await esComensal(deAntes, a)), { plazo: 5000, paso: 250 });
  const suya = [await esComensal(await paseDe(ana.contexto), a), await esComensal(deAntes, a)];
  comprobar(
    '«Cambiarme a esta mesa» es una sola entrada, sin «salir», las dos mesas se enteran y el pase de antes deja de valer',
    pedido.every((e) => e === 200 || e === 201) && dentro && entradas() - entradasAntes === 1 && salidas() === 0 && llegaron && seFue && String(base12) === '1,2,1' && String(suya) === 'true,false',
    `pedir ${pedido}, dentro ${dentro}, entradas ${entradas() - entradasAntes}, salidas ${salidas()}, la nueva lo ve ${llegaron}, la anterior lo ve ${seFue}, base ${base12}, vale el nuevo y el de antes ${suya}`,
  );

  // 13. Ahora está en `a` con su orden confirmada; `de` se llena y no la acepta.
  await pedir();
  while (enLaMesa(de) < 12) await ComensalHttp.sentar(servidor, personal, de);
  await escanear(de, a);
  const lugares13 = gastados(de);
  await cambiarme();
  const sigue = await titulo(`Sigues en la mesa ${a.numero}`).waitFor({ timeout: 10_000 }).then(() => true, () => false);
  const diceCual = await pagina.getByText(`La mesa ${de.numero} ya está completa`).isVisible();
  await pagina.getByRole('button', { name: `Seguir en la mesa ${a.numero}` }).click();
  const volvio = await titulo(`Estás en la mesa ${a.numero}`).waitFor({ timeout: 15_000 }).then(() => true, () => false);
  const base13 = [enLaMesa(de), enLaMesa(a), confirmadas(a), gastados(de) - lugares13];
  comprobar(
    'con la mesa nueva completa dice cuál, «Seguir» vuelve a la suya y su orden sigue confirmada',
    sigue && diceCual && volvio && String(base13) === '12,2,1,0',
    `sigue ${sigue}, dice cuál ${diceCual}, volvió ${volvio}, base ${base13}`,
  );

  // 14. Con `de` todavía completa, alguien más escanea y escribe unas cifras buenas: lo lee ahí mismo y no pierde el menú.
  const dani = await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 }, locale: 'es-MX' });
  const suPagina = await dani.newPage();
  await suPagina.goto(`${ORIGEN}/m/${de.codigo}`);
  const unirse = suPagina.getByRole('button', { name: `Unirme a la mesa ${de.numero}` });
  await unirse.click({ timeout: 20_000 });
  const hoja = suPagina.getByRole('dialog');
  const casillas = hoja.getByLabel('Las seis cifras de la entrada');
  await casillas.fill((await personal.darEntrada(de.numero)).cifras);
  await hoja.getByRole('button', { name: 'Entrar a la mesa' }).click();
  const loDice = await hoja.getByRole('alert').getByText('Esta mesa ya está completa').waitFor({ timeout: 10_000 }).then(() => true, () => false);
  const conserva = (await casillas.inputValue().catch(() => '')).length === 6;
  await hoja.getByRole('button', { name: 'Cerrar' }).click().catch(() => undefined);
  const sigueElBoton = await unirse.waitFor({ timeout: 5000 }).then(() => true, () => false);
  comprobar(
    'con la mesa completa, quien escribe las cifras lo lee en la misma hoja y se queda en el menú con «Unirme»',
    loDice && conserva && sigueElBoton && enLaMesa(de) === 12,
    `lo dice ${loDice}, conserva las cifras ${conserva}, sigue el botón ${sigueElBoton}, en la mesa ${enLaMesa(de)}`,
  );
  await dani.close();

  // 15. Se libera un lugar, el cambio se hace en el servidor y al teléfono no le llega ni la respuesta ni la cookie.
  await beto.pagina.evaluate(() => fetch('/api/v1/p/mesa/salir', { method: 'POST' }));
  await escanear(de, a);
  const lugares15 = gastados(de);
  let perdidas = 0;
  await pagina.route(`${ORIGEN}/api/v1/p/sesion/entrar`, async (ruta) => {
    if (perdidas > 0) return ruta.fallback();
    perdidas += 1;
    const cookie = await paseDe(ana.contexto);
    const cabeceras = ruta.request().headers();
    // Desde Node, para que el navegador no guarde la cookie nueva: la respuesta se perdió entera.
    await desdeNode(ruta.request().url(), { Cookie: cookie, 'Idempotency-Key': cabeceras['idempotency-key'] }, ruta.request().postData());
    await ruta.abort('connectionreset');
  });
  await cambiarme();
  const noAfirma = await titulo('Estamos confirmando tu cambio de mesa').waitFor({ timeout: 5000 }).then(() => true, () => false);
  const hechoYa = enLaMesa(a) === 1;
  const recogida = await yaSentada();
  const base15 = [enLaMesa(de), enLaMesa(a), gastados(de) - lugares15];
  comprobar(
    'si la respuesta del cambio se pierde, no afirma nada, repite el mismo intento y recoge la misma entrada sin gastar otro lugar',
    perdidas === 1 && noAfirma && hechoYa && recogida && String(base15) === '12,1,1',
    `perdidas ${perdidas}, no afirma ${noAfirma}, hecho ${hechoYa}, recogida ${recogida}, base ${base15}`,
  );

  // 16. Pasan tres minutos sin saber si se cambió: nada sale solo, y «Ver mi mesa» acierta tanto si no se hizo como si sí.
  await pagina.unroute(`${ORIGEN}/api/v1/p/sesion/entrar`);
  const lugares16 = gastados(a);
  const resultado16 = [];
  for (const seHizo of [false, true]) {
    await escanear(a, de);
    let hecho = false;
    await pagina.route(`${ORIGEN}/api/v1/p/sesion/entrar`, async (ruta) => {
      if (!ruta.request().postDataJSON().cambiarme) return ruta.fallback(); // «Ver mi mesa» sí llega
      if (seHizo && !hecho) {
        hecho = true;
        const cabeceras = { Cookie: await paseDe(ana.contexto), 'Idempotency-Key': ruta.request().headers()['idempotency-key'] };
        await desdeNode(ruta.request().url(), cabeceras, ruta.request().postData());
      }
      await ruta.abort('connectionreset');
    });
    await cambiarme();
    await titulo('Estamos confirmando tu cambio de mesa').waitFor({ timeout: 5000 });
    await pagina.evaluate(() => {
      const deVerdad = Date.now.bind(Date);
      Date.now = () => deVerdad() + 180_000;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const sinSaber = await titulo('No pudimos confirmar tu cambio de mesa').waitFor({ timeout: 5000 }).then(() => true, () => false);
    const alVencer = entradas();
    await pagina.evaluate(() => void window.dispatchEvent(new Event('online')));
    await pagina.waitForTimeout(4000); // más que el ritmo de las repeticiones
    const quieto = entradas() === alVencer;
    if (sinSaber) await pagina.getByRole('button', { name: 'Ver mi mesa' }).click();
    const llego = !sinSaber ? false : seHizo ? await yaSentada() : await titulo(`Estás en la mesa ${de.numero}`).waitFor({ timeout: 15_000 }).then(() => true, () => false);
    resultado16.push(sinSaber && quieto && llego, enLaMesa(de), enLaMesa(a), gastados(a) - lugares16);
    await pagina.unroute(`${ORIGEN}/api/v1/p/sesion/entrar`);
  }
  comprobar(
    'a los tres minutos sin respuesta deja de repetir, y «Ver mi mesa» lleva a la de antes si no se hizo y a la nueva si sí',
    String(resultado16) === 'true,12,1,0,true,11,2,1',
    `[no se hizo | sí se hizo] bien, en la de antes, en la nueva, lugares gastados: ${resultado16}`,
  );
  for (const m of [ana, beto, caro]) await m.contexto.close();
}

/**
 * El aviso que llega tarde al otro worker (AC-40.2, T-4.87). La línea está en el worker al día, que anuncia la versión nueva
 * enseguida; las lecturas caen en el atrasado, que hasta 700 ms después sirve de su memoria la anterior. **Sólo pasa si ya
 * la tenía en memoria**: por eso se le lee una vez antes del cambio. Y si no iba atrasado, o no le tocó ninguna lectura que
 * dijera qué versión espera, el paso no probó nada y sale en rojo.
 */
async function avisoAtrasado(navegador, mesaDelCambio, mesaDeLaVuelta, sentarEn) {
  const atrasada = await arrancarAtrasada(servidor);
  const VISTO_EN_MS = 5000;
  const casos = [
    ['un cambio se ve en menos de 5 s aunque el otro worker, atrasado, conteste todas las lecturas', mesaDelCambio, false, 2],
    ['un cambio que pasó con la app oculta se ve en menos de 5 s al volver, aunque conteste el otro worker, atrasado', mesaDeLaVuelta, true, 3],
  ];
  for (const [nombre, mesa, oculta, maximo] of casos) {
    await sentarEn(mesa); // alguien más, para que la pantalla diga cuántas personas hay
    const m = await abrirMesa(navegador, mesa, { sinWorker: true });
    await esperarA(m.lineaAbierta, { plazo: 8000 });
    const habia = parseInt(await m.pagina.getByText(/^\d+ personas en la mesa$/).innerText(), 10);
    const dejar = await desviarLecturas(servidor, m.pagina, atrasada, [RUTA_ESTADO]);
    await espera(2000);
    await enSuMemoria(m.pagina, atrasada, RUTA_ESTADO);
    await espera(400);
    if (oculta) await m.pagina.evaluate(() => window.__ocultar(true));
    const control = await sinEnterarse({ pagina: m.pagina, otra: atrasada, ruta: RUTA_ESTADO, dejar, escribir: () => sentarEn(mesa) });
    const t0 = control.en;
    if (oculta) await m.pagina.evaluate(() => window.__ocultar(false));
    const visto = await esperarA(() => personas(m.pagina, habia + 1), { plazo: 30_000, paso: 50 });
    const tardo = Date.now() - t0;
    await espera(1500);
    const lecturas = m.lecturas(t0 - 200).map((l) => l.t - t0);
    const ejercido = control.atrasada && dejar.cuantas() > 0;
    comprobar(
      nombre,
      ejercido && visto && tardo < VISTO_EN_MS && lecturas.length <= maximo,
      `${ejercido ? '' : 'no se ejerció el atraso: '}el otro iba atrasado ${control.atrasada}, le tocaron ${dejar.cuantas()}, visto ${visto} a los ${tardo} ms, lecturas a los ${lecturas.join(', ')} ms`,
    );
    await dejar();
    await m.contexto.close();
  }
  await atrasada.detener();
}

/**
 * 19 y 20. Tres teléfonos en la misma mesa. A dos se les calla la línea después de un latido; a uno de ellos se le quitó
 * además el plazo del silencio, y es quien prueba que la línea de verdad estaba callada.
 */
async function lineaCallada(navegador, mesa) {
  const inter = await abrirIntermediario(servidor, RUTA_LINEA);
  /** El teléfono y la línea que tiene abierta, ya con todo lo de su entrada leído. */
  const telefono = async (opciones) => {
    const m = await abrirMesa(navegador, mesa, { origen: inter.origen, ...opciones });
    await esperarA(m.lineaAbierta, { plazo: 8000 });
    return { ...m, linea: inter.lineas.at(-1) };
  };
  const callado = await telefono();
  const control = await telefono({ preparar: sinPlazoDeSilencio });
  const sano = await telefono();
  const todos = [callado, control, sano];
  const cuantas = parseInt(await sano.pagina.getByText(/^\d+ personas en la mesa$/).innerText(), 10);
  const juntos = await esperarA(async () => (await Promise.all(todos.map((m) => personas(m.pagina, cuantas)))).every(Boolean), { plazo: 8000 });
  const latieron = await callarTrasUnLatido([callado.linea, control.linea]);
  await ComensalHttp.sentar(servidor, personal, mesa);
  const t0 = Date.now();
  const alSentarse = await Promise.all(todos.map((m) => m.lineaAbierta()));
  const tardo = {};
  const mirar = (quien, m) => esperarA(() => personas(m.pagina, cuantas + 1), { plazo: 62_000, paso: 50 }).then((visto) => (tardo[quien] = visto ? Date.now() - t0 : null));
  await Promise.all([mirar('callado', callado), mirar('sano', sano)]);
  await espera(2000);
  const elControlLoVio = await personas(control.pagina, cuantas + 1);
  const quitados = await control.pagina.evaluate(() => window.__plazosQuitados);
  const [enElCallado, enElSano] = [callado, sano].map((m) => ({ lecturas: m.lecturas(t0 - 200).length, lineas: m.lineas(t0 - 200).length }));
  const otra = inter.lineas.length > 3 && callado.linea.cerrada && (await callado.lineaAbierta());
  // Sin latido, sin algo que se perdiera o con el navegador ya enterado de que no había línea, no se ejerció el fallo.
  const ejercido = juntos && latieron && alSentarse.every(Boolean) && callado.linea.tragado > 0 && control.linea.tragado > 0 && quitados > 0 && !elControlLoVio;
  const cuenta = `callado ${tardo.callado} ms ${JSON.stringify(enElCallado)}, sano ${tardo.sano} ms ${JSON.stringify(enElSano)}, el control lo vio: ${elControlLoVio}`;
  if (process.env.VERBOSO) decir(`  ${cuenta}`);
  const detalle = `${ejercido ? '' : `no se ejerció el silencio (juntos ${juntos}, latieron ${latieron}, abiertas ${alSentarse}, tragado ${callado.linea.tragado} y ${control.linea.tragado}, plazos quitados ${quitados}): `}${cuenta}, abrió otra: ${otra}`;
  comprobar(
    'una línea que se calla después de un latido no deja la pantalla vieja: el cambio se ve en menos de 60 s, con una lectura y otra línea',
    ejercido && tardo.callado !== null && tardo.callado < 60_000 && enElCallado.lecturas === 1 && enElCallado.lineas === 1 && otra,
    detalle,
  );
  // Dos, si la primera la contestó el worker al que todavía no le había llegado el aviso (AC-40.2).
  comprobar('con la línea sana, en ese mismo rato, sólo lo que pide un cambio y ninguna línea más', tardo.sano !== null && tardo.sano < 5000 && [1, 2].includes(enElSano.lecturas) && enElSano.lineas === 0, detalle);
  for (const m of todos) await m.contexto.close();
  inter.dejar();
}

async function main() {
  servidor = await prepararServidor();
  ORIGEN = servidor.origen;
  personal = await PersonalDeGuion.entrar(servidor);
  const mesas = servidor.mesas();
  if (mesas.length < 8) throw new Error('La semilla debe traer 8 mesas.');
  const mesa = (i) => mesas[i];
  /** Otro comensal se sienta en la mesa con su propia llave: una escritura que la mesa ve. */
  const sentarOtro = (i) => ComensalHttp.sentar(servidor, personal, mesa(i));
  const navegador = await abrirNavegador();
  try {
    // ¿Existe ya la ruta real? Con la cookie de un comensal: el contrato de T-3.0 contesta 404; T-3.20, 200.
    const sonda = await abrirMesa(navegador, mesa(0));
    const estadoRuta = await sonda.pagina.evaluate(async (ruta) => {
      const control = new AbortController();
      const r = await fetch(ruta, { signal: control.signal, headers: { Accept: 'text/event-stream' } });
      control.abort();
      return r.status;
    }, RUTA_LINEA);
    const rutaReal = estadoRuta === 200;
    decir(`La ruta de eventos responde ${estadoRuta}: ${rutaReal ? 'ruta real (T-3.20)' : 'ruta de contrato, 1–3 quedan pendientes'}.`);

    // 9. El service worker no toca la línea: con la página ya controlada por él, ninguna respuesta de la línea sale de él.
    const controlada = await esperarA(() => sonda.pagina.evaluate(() => Boolean(navigator.serviceWorker.controller)), { plazo: 15_000 });
    if (controlada) {
      const antes = sonda.respuestasLinea.length;
      await sonda.pagina.reload();
      await sonda.pagina.getByRole('heading', { name: /Estás en la mesa/ }).waitFor({ timeout: 15_000 });
      await esperarA(() => sonda.respuestasLinea.length > antes, { plazo: 8000 });
      const nuevas = sonda.respuestasLinea.slice(antes);
      comprobar('la línea no pasa por el service worker', nuevas.length > 0 && nuevas.every((r) => !r.delWorker), JSON.stringify(nuevas));
    } else {
      comprobar('la línea no pasa por el service worker', false, 'el worker no llegó a controlar la página');
    }
    comprobar(
      'la línea sale con Sec-Fetch-Site: same-origin y Sec-Fetch-Mode: cors',
      sonda.cabecerasLinea.length > 0 && sonda.cabecerasLinea.every((c) => c.sitio === 'same-origin' && c.modo === 'cors'),
      JSON.stringify(sonda.cabecerasLinea.slice(0, 3)),
    );
    await sonda.contexto.close();

    // 1–3. Con la ruta real.
    if (rutaReal) {
      const m = await abrirMesa(navegador, mesa(1));
      const abierta = await esperarA(m.lineaAbierta, { plazo: 8000 });
      await espera(2000);
      const t0 = Date.now();
      await sentarOtro(1);
      const vista = await esperarA(() => personas(m.pagina, 2), { plazo: 3000 });
      await espera(3000);
      const tras = m.lecturas(t0);
      comprobar(
        'un cambio provoca una sola lectura con If-None-Match',
        abierta && vista && tras.length === 1 && Boolean(tras[0].etag),
        `línea abierta ${abierta}, visto ${vista}, lecturas ${JSON.stringify(tras.map((l) => Boolean(l.etag)))}`,
      );

      // Al volver a primer plano se lee una vez (8); el `hola` de la línea nueva trae la misma versión: ninguna más.
      await m.pagina.evaluate(() => window.__ocultar(true));
      await espera(1000);
      const t1 = Date.now();
      await m.pagina.evaluate(() => window.__ocultar(false));
      const reabierta = await esperarA(m.lineaAbierta, { plazo: 5000 });
      await espera(3000);
      comprobar('un hola con la misma versión no provoca ninguna lectura', reabierta && m.lecturas(t1).length === 1, `línea ${reabierta}, lecturas ${m.lecturas(t1).length}`);
      await m.contexto.close();

      // 3. La lectura tras el aviso cae en «el otro worker», que aún contesta con la versión vieja (304).
      let viejas = 0;
      let armado = false;
      const toca = (metodo) => armado && viejas === 0 && metodo === 'GET';
      if (WEBKIT) {
        servidor.frente.estado.interceptar = (peticion, salida) => {
          if (peticion.url !== RUTA_ESTADO || !toca(peticion.method)) return false;
          viejas += 1;
          salida.writeHead(304, { etag: peticion.headers['if-none-match'] ?? '' }).end();
          return true;
        };
      }
      const c = await abrirMesa(navegador, mesa(2), {
        rutas: WEBKIT
          ? undefined
          : (p) =>
              p.route(`${ORIGEN}${RUTA_ESTADO}`, async (ruta) => {
                if (toca(ruta.request().method())) {
                  viejas += 1;
                  await ruta.fulfill({ status: 304, headers: { ETag: ruta.request().headers()['if-none-match'] ?? '' } });
                  return;
                }
                await ruta.fallback();
              }),
      });
      await esperarA(c.lineaAbierta, { plazo: 8000 });
      await espera(2000);
      armado = true;
      const t2 = Date.now();
      await sentarOtro(2);
      await espera(4000);
      const l = c.lecturas(t2);
      const hueco = l.length >= 2 ? l[1].t - l[0].t : 0;
      comprobar(
        'una lectura que cae en el otro worker con el ETag viejo se repite una vez',
        viejas === 1 && l.length === 2 && hueco >= 250 && (await personas(c.pagina, 2)),
        `lecturas ${l.length}, hueco ${hueco} ms`,
      );
      await c.contexto.close();
      if (WEBKIT) servidor.frente.estado.interceptar = null;
    } else {
      for (const n of [
        'un cambio provoca una sola lectura con If-None-Match',
        'un hola con la misma versión no provoca ninguna lectura',
        'una lectura que cae en el otro worker con el ETag viejo se repite una vez',
      ])
        anotar(n, 'pendiente', 'la ruta real llega con T-3.20');
    }

    // 4. Tres fallos → modo degradado con el intervalo de la fase (armando: 3 s) y un intento de línea por minuto.
    {
      const rutas = rutaReal ? (p) => p.route(`${ORIGEN}${RUTA_LINEA}`, (r) => r.fulfill(json(404, 'NO_ENCONTRADO', 'No existe.'))) : undefined;
      const d = await abrirMesa(navegador, mesa(3), { rutas });
      const t0 = d.peticiones.find((p) => p.ruta === RUTA_LINEA)?.t ?? Date.now();
      await espera(25_000);
      const intentos = d.lineas(t0).length;
      const tercer = d.lineas(t0)[2]?.t ?? Date.now();
      const tiempos = d.lecturas(tercer + 500).map((p) => p.t);
      const huecos = tiempos.slice(1).map((t, i) => t - tiempos[i]);
      const med = huecos.length ? mediana(huecos) : 0;
      await esperarA(() => d.lineas(t0).length >= 4, { plazo: 50_000, paso: 500 });
      const enUnMinuto = d.lineas(t0).length;
      comprobar(
        'tres fallos pasan al modo degradado con el intervalo de la fase (3 s armando) y un intento de línea por minuto',
        intentos === 3 && med >= 2700 && med <= 3600 && huecos.length >= 5 && enUnMinuto === 4,
        `intentos en 25 s ${intentos}, mediana entre lecturas ${med} ms (${huecos.length}), intentos al minuto ${enUnMinuto}`,
      );
      await d.contexto.close();
    }

    // 5. Un 403 de la ruta de eventos (el borde la bloquea) deja la mesa funcionando.
    {
      // Con la línea real también salen bien 3 intentos o menos: sin contar, el 403 podría no llegar a simularse.
      let simulados = 0;
      const f = await abrirMesa(navegador, mesa(4), {
        rutas: (p) =>
          p.route(`${ORIGEN}${RUTA_LINEA}`, (r) => {
            simulados += 1;
            return r.fulfill(json(403, 'PROHIBIDO', 'Bloqueada en el borde.'));
          }),
      });
      await espera(8000);
      await sentarOtro(4);
      const vista = await esperarA(() => personas(f.pagina, 2), { plazo: 5000 });
      const sinError = !(await f.pagina.getByRole('heading', { name: /La mesa se cerró|Algo salió mal/ }).isVisible());
      comprobar('un 403 de la ruta de eventos deja la mesa funcionando', simulados > 0 && vista && sinError && f.lineas().length <= 3, `403 simulados ${simulados}, visto ${vista}, sin error ${sinError}, intentos ${f.lineas().length}`);
      await f.contexto.close();
    }

    // 6. Un 410 detiene la línea sin bucle (la lectura antes de recrearla también da 410).
    {
      // La mesa puede cerrarse antes de que la bienvenida llegue a pintarse: no se espera.
      const g = await abrirMesa(navegador, mesa(5), {
        bienvenida: false,
        rutas: async (p) => {
          await p.route(`${ORIGEN}${RUTA_LINEA}`, (r) => r.fulfill(json(410, 'SESION_CERRADA', 'La mesa se cerró.')));
          await p.route(`${ORIGEN}${RUTA_ESTADO}`, (r) =>
            r.request().method() === 'GET' ? r.fulfill(json(410, 'SESION_CERRADA', 'La mesa se cerró.')) : r.fallback(),
          );
        },
      });
      const cerrada = await esperarA(() => g.pagina.getByRole('heading', { name: 'La mesa se cerró' }).isVisible(), { plazo: 8000 });
      const t0 = Date.now();
      await espera(15_000);
      const abiertas = await g.pagina.evaluate(() => window.__lineas.filter((l) => l.readyState !== 2).length);
      comprobar(
        'un 410 detiene la línea sin bucle',
        cerrada && g.lineas(t0).length === 0 && g.lecturas(t0).length === 0 && g.lineas().length <= 1 && abiertas === 0,
        `cerrada ${cerrada}, líneas ${g.lineas().length}, lecturas tras el cierre ${g.lecturas(t0).length}`,
      );
      await g.contexto.close();
    }

    // 7 y 8. Página oculta: nada vivo; al volver, una lectura inmediata.
    {
      const h = await abrirMesa(navegador, mesa(6));
      await espera(6000);
      await h.pagina.evaluate(() => window.__ocultar(true));
      const tOculta = Date.now();
      const cerradas = await h.pagina.evaluate(() => window.__lineas.every((l) => l.readyState === 2));
      await espera(40_000);
      const pedidas = h.peticiones.filter((p) => p.t > tOculta + 200).length;
      // Temporizadores de más de 1 s que sigan pendientes (lo de menos es el render de React).
      const vivos = await h.pagina.evaluate(() => [...window.__temporizadores.values()].filter((t) => t.ms >= 1000).map((t) => t.ms));
      const intervalos = await h.pagina.evaluate(() => window.__intervalos.size);
      comprobar(
        'al ocultar la página no queda línea, petición ni temporizador',
        cerradas && pedidas === 0 && vivos.length === 0,
        `líneas cerradas ${cerradas}, peticiones en 40 s ${pedidas}, temporizadores ${JSON.stringify(vivos)}, intervalos ${intervalos}`,
      );
      const t1 = Date.now();
      await h.pagina.evaluate(() => window.__ocultar(false));
      const inmediata = await esperarA(() => h.lecturas(t1).length > 0, { plazo: 1000, paso: 20 });
      const primera = h.lecturas(t1)[0];
      comprobar('al volver, una lectura inmediata', inmediata, `primera lectura a ${primera ? primera.t - t1 : '—'} ms`);
      await h.contexto.close();
    }

    // 11. El personal libera la mesa: el `fin` llega por la línea real y detiene todo.
    {
      const k = await abrirMesa(navegador, mesa(7));
      await esperarA(k.lineaAbierta, { plazo: 8000 });
      await espera(2000);
      await personal.liberar(mesa(7).numero);
      const cerrada = await esperarA(() => k.pagina.getByRole('heading', { name: 'La mesa se cerró' }).isVisible(), { plazo: 8000 });
      const fines = await k.pagina.evaluate(() => window.__fines.length);
      const t0 = Date.now();
      await espera(10_000);
      const abiertas = await k.pagina.evaluate(() => window.__lineas.filter((l) => l.readyState !== 2).length);
      comprobar(
        'al liberar la mesa llega `fin`, la pantalla dice «La mesa se cerró» y no queda línea ni lectura',
        cerrada && fines === 1 && abiertas === 0 && k.lineas(t0).length === 0 && k.lecturas(t0).length === 0,
        `cerrada ${cerrada}, fin ${fines}, líneas abiertas ${abiertas}, lecturas tras el cierre ${k.lecturas(t0).length}`,
      );
      await k.contexto.close();
    }

    // A la vez: 19 y 20 son más de un minuto de espera, y van en otra mesa.
    // 12–16 y 19–20. En WebKit, uno tras otro: ahí la red se corta en el frente, para todos los teléfonos a la vez.
    if (WEBKIT) await cambioDeMesa(navegador);
    await Promise.all([!WEBKIT && cambioDeMesa(navegador), lineaCallada(navegador, mesa(1))]);
    await avisoAtrasado(navegador, mesa(0), mesa(3), (m) => ComensalHttp.sentar(servidor, personal, m)); // 17–18
  } finally {
    await navegador.close();
  }
}

try {
  await main();
} catch (error) {
  decir('FALLO — la verificación se interrumpió:', error instanceof Error ? error.message : error);
  resultados.push({ nombre: 'interrumpida', estado: 'fallo' });
} finally {
  await servidor?.detener();
}
const completos = resumirMotor(resultados.length, PASOS);
const fallidas = resultados.filter((r) => r.estado === 'fallo');
const pendientes = resultados.filter((r) => r.estado === 'pendiente');
if (fallidas.length > 0) {
  decir(`\n${fallidas.length} comprobación(es) fallaron.`);
  process.exit(1);
}
if (pendientes.length > 0) {
  decir(`\n${pendientes.length} comprobación(es) pendientes de la ruta real (T-3.20): no es éxito.`);
  process.exit(2);
}
if (completos) decir('\nCanal de avisos verificado.');
