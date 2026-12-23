#!/usr/bin/env node
/**
 * Verificación de la app del personal (T-3.16: ciclo y correcciones; T-3.29: el aparato sin autorizar) en un Chromium
 * real contra uvicorn con DOS workers. Corre en la CI (`verificar-todo.mjs`) y a mano. Las solicitudes de entrada y el
 * aviso de la mesa por limpiar (los antiguos pasos B y D) salieron con T-4.26 (Spec 004, A14).
 *
 *   npm --prefix frontend run build
 *   node frontend/scripts/verificar-personal.mjs
 *
 * Prepara su propio servidor (`comun.mjs`: base nueva, semilla, uvicorn con dos workers y el dueño de guiones) y usa
 * la **variante segura**, la de un restaurante nuevo: los comensales son peticiones HTTP que se unen con las cifras que
 * les da otro aparato del personal (Lupita, por la API); Marisol, capitana, es el navegador. Ni el código de la mesa,
 * ni las cifras ni las cookies se imprimen. Con `VERBOSO=1`, al fallar enseña el texto de la pantalla (tachado).
 *
 * Una línea `ok` o `FALLO` por paso; código 0 sólo si todos pasan:
 *   A. cerrar cuentas → validar los dos pagos → mesa limpia (la mesa queda libre en la base);
 *   B. mandar la ronda y cancelar un ítem antes de la cocina (queda «cancelado»);
 *   C. otro aparato sin autorizar: aviso con código y QR, sin nombres ni teclado; el dueño lo aprueba por la API y el
 *      aparato pasa solo a la lista de nombres (AC-41.1, AC-41.2);
 *   D. el dueño da de baja ese aparato con la persona dentro: vuelve al aviso (AC-41.5), el primero sigue operando;
 *   E. por el camino de A y B, la tarjeta y el detalle dicen el nombre de cada fase y su reloj (AC-30.10 a AC-30.12):
 *      «Ordenando · 1 de 2 listos», «Comanda lista», «En cocina», «Atendida» con «Sobremesa», «Pagando», «Por
 *      limpiar» y «Libre»; y ninguna pantalla dice «flotante»;
 *   F. la cuenta que cierra Marisol se abre sola en el teléfono de un comensal con pantalla (T-4.57, AC-29.19): con un
 *      platillo abierto, dice quién la cerró y que lo no confirmado no se pidió, con el foco ahí; si recarga sin haberla
 *      cerrado se abre otra vez, cerrada ya no, y reabierta y vuelta a cerrar con la app fuera de la vista, sí.
 *
 * El primer aparato (el que corre A y B) se autoriza igual antes de A, sin contar como paso.
 */
import { abrirNavegador, ComensalHttp, esperar as espera, limpio, PersonalDeGuion, PIN_DESARROLLO as PIN, prepararServidor, secreto, SLUG, unirseEnPantalla } from './comun.mjs';

const CODIGO_DE_APARATO = /[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}/;
let servidor;
const resultados = [];
const anotar = (nombre, bien, detalle = '') => {
  resultados.push(bien);
  console.log(limpio(`${bien ? 'ok' : 'FALLO'} — ${nombre}${!bien && detalle ? ` (${detalle})` : ''}`));
};

/** Lo que el dueño hace en su panel: escribe el código que ve en el aparato y le pone nombre. */
async function aprobarEnElPanel(pagina, nombre) {
  await pagina.getByRole('img', { name: /^Código QR de / }).waitFor({ timeout: 8000 });
  const codigo = (await pagina.locator('body').innerText()).match(CODIGO_DE_APARATO)?.[0];
  if (!codigo) throw new Error('El aviso no mostró un código.');
  return servidor.aprobarAparato(secreto(codigo, 'codigo-de-aparato'), nombre);
}

async function main() {
  servidor = await prepararServidor();
  const ORIGEN = servidor.origen;
  // Las cifras las da otro aparato, ya autorizado y con su persona dentro: la pantalla de Marisol no cambia.
  const salon = await PersonalDeGuion.entrar(servidor, { persona: 'Lupita', aparato: 'Teléfono de Lupita' });
  const [mesaA, mesaB, mesaF] = servidor.mesas();
  const nA = mesaA.numero;
  const nB = mesaB.numero;
  const sentar = (mesa) => ComensalHttp.sentar(servidor, salon, mesa);
  const menu = await (await fetch(`${ORIGEN}/api/v1/p/menu/${SLUG}`)).json();
  const { id: platillo, nombre: nombrePlatillo } = menu.categorias.flatMap((c) => c.platillos).find((p) => p.disponible !== false);

  const navegador = await abrirNavegador();
  const pagina = await (await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 820, height: 1180 } })).newPage();
  const tarjeta = (n) => pagina.getByRole('button', { name: new RegExp(`^Mesa ${n},`) });
  const encabezado = (n) => pagina.getByRole('heading', { name: `Mesa ${n}`, exact: true }).locator('xpath=..');
  /** Lo que faltó de E: se apunta y se sigue, para saber todas las fases que fallan y no sólo la primera. */
  const faltan = [];
  const fase = (que, donde, texto) => donde.getByText(texto).first().waitFor({ timeout: 8000 }).catch(() => faltan.push(que));
  const sinFlotante = async (que) => {
    if (/flotante/i.test(await pagina.locator('body').innerText())) faltan.push(`«flotante» a la vista en ${que}`);
  };
  try {
    // La tablet de la barra: sin aparato autorizado, el dueño la aprueba y pasa a la lista de nombres.
    await pagina.goto(`${ORIGEN}/staff/${SLUG}`);
    await aprobarEnElPanel(pagina, 'Tablet de la barra');
    await pagina.getByRole('heading', { name: '¿Quién eres?' }).waitFor({ timeout: 15_000 });
    await pagina.getByRole('button', { name: 'Entrar como Marisol' }).click();
    for (const d of PIN) await pagina.getByRole('button', { name: d, exact: true }).click();
    await pagina.getByRole('button', { name: 'Entrar', exact: true }).click();
    await pagina.getByRole('heading', { name: 'Mesas' }).waitFor();

    // A. Cerrar cuentas → validar pagos → mesa limpia.
    const a1 = await sentar(mesaA);
    const a2 = await sentar(mesaA);
    await a1.agregar(platillo);
    await a2.agregar(platillo, 2);
    await a1.confirmar();
    await a2.confirmar();
    await fase('tarjeta «Comanda lista · N min»', tarjeta(nA), /^Comanda lista\s·\s\d+\smin$/);
    await tarjeta(nA).click();
    await pagina.getByRole('heading', { name: `Mesa ${nA}` }).waitFor();
    await fase('detalle «Comanda lista»', encabezado(nA), /^Comanda lista\s·\s\d+\smin$/);
    await pagina.getByRole('button', { name: 'Atender', exact: true }).click();
    await fase('detalle «En cocina»', encabezado(nA), /^En cocina\s·\s\d+\smin$/);
    await espera(500); // el botón que pasa de «Atender» a «Servida» ignora los toques 400 ms (T-4.11)
    await pagina.getByRole('button', { name: 'Servida', exact: true }).click();
    await fase('detalle «Atendida»', encabezado(nA), /^Atendida$/);
    await fase('detalle «Sobremesa · N min»', encabezado(nA), /^Sobremesa\s·\s\d+\smin$/);
    await pagina.getByRole('button', { name: 'Cerrar todas las cuentas' }).click();
    await pagina.getByRole('button', { name: 'Cerrar todas', exact: true }).click();
    await pagina.getByRole('button', { name: /^Validar el pago de / }).first().waitFor({ timeout: 8000 });
    await fase('detalle «Pagando · N min»', encabezado(nA), /^Pagando\s·\s\d+\smin$/);
    await sinFlotante('las cuentas cerradas');
    for (let i = 1; i <= 2; i++) {
      // El alias de quien entra por el QR lo pone el servidor («Comensal N»): se valida el primero que quede.
      await pagina.getByRole('button', { name: /^Validar el pago de / }).first().click();
      await pagina.getByRole('button', { name: /^Sí, cobré/ }).click();
      await pagina.getByText(/Pagada · Marisol/).nth(i - 1).waitFor({ timeout: 8000 });
    }
    await fase('detalle «Por limpiar · N min»', encabezado(nA), /^Por limpiar\s·\s\d+\smin$/);
    await sinFlotante('la mesa por limpiar');
    await pagina.getByRole('button', { name: 'Mesa limpia' }).click();
    await pagina.getByRole('button', { name: 'Sí, está limpia' }).click();
    await fase('detalle «Libre»', encabezado(nA), /^Libre$/);
    const viva = servidor.sql(`select count(*) from sesion_grupal s join mesa m on m.id = s.mesa_id join restaurante r on r.id = m.restaurante_id where r.slug = '${SLUG}' and m.numero = ${nA} and s.estado <> 'cerrada'`);
    anotar('A. cerrar cuentas → validar pagos (a nombre de Marisol) → mesa limpia deja la mesa libre', viva === '0', `sesiones vivas: ${viva}`);

    // B. Mandar la ronda y cancelar un ítem antes de la cocina.
    const b1 = await sentar(mesaB);
    await sentar(mesaB); // el segundo no pide: así la ronda espera y se puede «Mandar la ronda»
    await b1.agregar(platillo);
    await b1.confirmar();
    await pagina.goto(`${ORIGEN}/staff/${SLUG}`);
    await fase('tarjeta «Ordenando · 1 de 2 listos»', tarjeta(nB), /^Ordenando\s·\s1\sde\s2\slistos$/);
    await tarjeta(nB).click();
    await pagina.getByRole('heading', { name: `Mesa ${nB}` }).waitFor();
    await sinFlotante('una mesa armando');
    await pagina.getByRole('button', { name: 'Mandar la ronda' }).click();
    await pagina.getByLabel('Comanda 1').waitFor({ timeout: 8000 });
    await pagina.getByRole('button', { name: /^Cancelar .* de / }).click();
    await pagina.getByRole('button', { name: 'Cancelar el platillo' }).click();
    await pagina.getByText('(cancelado)').waitFor({ timeout: 8000 });
    anotar('B. mandar la ronda y cancelar un ítem antes de la cocina lo deja «cancelado»', true);
    anotar('E. la tarjeta y el detalle dicen el nombre de cada fase y su reloj, sin «flotante»', faltan.length === 0, `faltó: ${faltan.join('; ')}`);

    // F. La cuenta que cierra el personal se abre sola en el teléfono del comensal. Va con la tablet de la barra, antes de C.
    const cliente = await (await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 } })).newPage();
    cliente.setDefaultTimeout(15_000);
    const suMesa = `${ORIGEN}/m/${mesaF.codigo}`;
    const miCuenta = cliente.getByRole('dialog', { name: 'Mi cuenta' });
    const seAbre = () => miCuenta.getByRole('heading', { name: 'Marisol cerró tu cuenta.' }).waitFor().then(() => true, () => false);
    const barra = cliente.getByRole('button', { name: /^Mi cuenta · / });
    const elPlatillo = async () => {
      await cliente.getByRole('button', { name: new RegExp(nombrePlatillo) }).first().click();
      await cliente.getByRole('button', { name: /^Agregar a mi orden/ }).click();
    };
    await cliente.goto(suMesa);
    await unirseEnPantalla(cliente, (await salon.darEntrada(mesaF.numero)).cifras);
    await elPlatillo();
    await cliente.getByRole('button', { name: 'Volver al menú' }).click();
    await cliente.getByRole('button', { name: /^Mi orden/ }).click();
    await cliente.getByRole('button', { name: /^Confirmar mi orden/ }).click(); // sólo hay un comensal: sale la comanda
    await cliente.getByText(/Ronda 1/).first().waitFor();
    await cliente.keyboard.press('Escape');
    await elPlatillo(); // lo de la siguiente ronda se queda sin confirmar, con el detalle abierto

    await pagina.goto(`${ORIGEN}/staff/${SLUG}`);
    await tarjeta(mesaF.numero).click();
    const cerrarLaSuya = pagina.getByRole('button', { name: /^Cerrar la cuenta de / });
    await cerrarLaSuya.click();

    const alMomento = await seAbre();
    const dice = (await miCuenta.getByText(/Ya no puedes pedir desde tu teléfono/).isVisible()) && (await miCuenta.getByText('Lo que no habías confirmado no se pidió.').isVisible());
    const sinDetalle = await cliente.waitForFunction(() => !location.pathname.includes('/platillo/'), null, { timeout: 5000 }).then(() => true, () => false);
    const foco = await cliente.evaluate(() => document.activeElement?.textContent ?? '');
    const unaSola = (await cliente.getByRole('dialog').count()) === 1;
    await cliente.goBack();
    await espera(500);
    const atras = !new URL(cliente.url()).pathname.includes('/platillo/');

    await cliente.goto(suMesa); // no la había cerrado: al volver a cargar se abre otra vez
    const trasRecargar = await seAbre();
    if (trasRecargar) await miCuenta.getByRole('button', { name: 'Cerrar la hoja de mi cuenta' }).click();
    const focoEnLaBarra = await cliente.waitForFunction(() => document.activeElement?.textContent?.startsWith('Mi cuenta'), null, { timeout: 5000 }).then(() => true, () => false);
    await cliente.goto(suMesa);
    await barra.waitFor();
    await espera(1500);
    const unaVez = (await cliente.getByRole('dialog').count()) === 0;

    await cliente.goto('about:blank');
    await pagina.getByRole('button', { name: /^Reabrir la cuenta de / }).click();
    await cerrarLaSuya.waitFor();
    await espera(500);
    await cerrarLaSuya.click();
    await pagina.getByRole('button', { name: /^Reabrir la cuenta de / }).waitFor();
    await cliente.goto(suMesa);
    const otroCierre = await seAbre();
    const pasos = { alMomento, dice, sinDetalle, foco: foco === 'Marisol cerró tu cuenta.', unaSola, atras, trasRecargar, focoEnLaBarra, unaVez, otroCierre };
    const fallaron = Object.keys(pasos).filter((k) => !pasos[k]);
    anotar('F. la cuenta que cierra el personal se abre sola: al momento, tras recargar, una vez por cierre y al volver', fallaron.length === 0, `falló: ${fallaron.join(', ')}`);

    // C. Otro aparato (el teléfono de un mesero): sin autorizar no ve nombres; al aprobarlo pasa solo a la lista.
    const otro = await (await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 375, height: 667 } })).newPage();
    await otro.goto(`${ORIGEN}/staff/${SLUG}`);
    await otro.getByRole('heading', { name: 'Este aparato no está autorizado' }).waitFor({ timeout: 8000 });
    await otro.getByRole('img', { name: /^Código QR de / }).waitFor({ timeout: 8000 });
    const textoAviso = await otro.locator('body').innerText();
    const sinNombres = !/Marisol|Ernesto|¿Quién eres\?/.test(textoAviso) && !/La Ceiba/.test(textoAviso);
    const aparato = await aprobarEnElPanel(otro, 'Teléfono de Marisol');
    const lista = await otro.getByRole('heading', { name: '¿Quién eres?' }).waitFor({ timeout: 15_000 }).then(() => true, () => false);
    anotar('C. aparato sin autorizar: aviso con código y QR sin nombres; al aprobarlo pasa solo a la lista de nombres', sinNombres && lista, `sin nombres ${sinNombres}, lista ${lista}`);

    // D. Dentro con su PIN; el dueño da de baja el aparato: vuelve al aviso. La tablet de la barra sigue operando.
    await otro.getByRole('button', { name: 'Entrar como Marisol' }).click();
    for (const d of PIN) await otro.getByRole('button', { name: d, exact: true }).click();
    await otro.getByRole('button', { name: 'Entrar', exact: true }).click();
    await otro.getByRole('heading', { name: 'Mesas' }).waitFor({ timeout: 8000 });
    const baja = await aparato.baja();
    const vuelve = await otro.getByRole('heading', { name: 'Este aparato no está autorizado' }).waitFor({ timeout: 15_000 }).then(() => true, () => false);
    const sinPin = (await otro.getByRole('button', { name: 'Entrar', exact: true }).count()) === 0;
    await pagina.goto(`${ORIGEN}/staff/${SLUG}`);
    const sigue = await pagina.getByRole('heading', { name: 'Mesas' }).waitFor({ timeout: 8000 }).then(() => true, () => false);
    anotar('D. la baja del aparato con la persona dentro la devuelve al aviso; la otra tablet sigue en las mesas', baja.estado < 300 && vuelve && sinPin && sigue, `baja ${baja.estado}, aviso ${vuelve}, sin PIN ${sinPin}, otra tablet ${sigue}`);
  } catch (error) {
    if (process.env.VERBOSO) console.log(limpio(await pagina.locator('body').innerText().catch(() => '')).slice(0, 1500));
    anotar('guion interrumpido', false, limpio(error.message).split('\n').slice(0, 4).join(' '));
  } finally {
    await navegador.close();
  }
  const fallos = resultados.filter((r) => !r).length;
  console.log(`${resultados.length - fallos} de ${resultados.length} pasos ok`);
  await servidor.detener();
  process.exit(fallos === 0 && resultados.length === 6 ? 0 : 1);
}
await main().catch(async (e) => {
  console.error(limpio(e.message));
  await servidor?.detener();
  process.exit(1);
});
