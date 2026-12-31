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
 * ni las cifras ni las cookies se imprimen. En WebKit (`MOTOR=webkit`, T-4.51) la tablet de la barra va sin *service
 * worker*, porque el paso H le retiene una lectura y `page.route` no ve las de una página que él controla. Con `VERBOSO=1`, al fallar enseña el texto de la pantalla (tachado).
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
 *      platillo abierto, dice quién la cerró y que lo no confirmado no se pidió, con el foco ahí; «atrás» la cierra sin
 *      regresar al platillo y ya no se abre sola; reabierta y vuelta a cerrar con la app fuera de la vista, sí, también si
 *      recarga sin haberla cerrado; cerrada con la flecha, ya no;
 *   G. «Yo pago la de Ana» (T-4.53, AC-31.13 a AC-31.15) con dos teléfonos: Marisol deja en la mesa la cuenta de quien
 *      pidió; quien mira abre «Cerrar mi cuenta» (sin botón de cerrar, con «Llamar al mesero»); con su lectura de la
 *      mesa retenida y un platillo cancelado, toca pagar y lee el total nuevo que manda el servidor; el otro la toma y
 *      **pierde la respuesta**: se repite solo, sin decir que no se hizo, y al llegarle dice que ya está en la suya;
 *      quien miraba, todavía sin saberlo, toca pagar y lee quién la paga; el cargo queda a nombre de quien la tomó y
 *      esa persona cierra su cuenta;
 *   H. una mesa sin movimiento (T-4.56, AC-30.13, AC-30.14 y AC-30.16): al cruzar los minutos de revisar suena una vez
 *      y sale el aviso en la lista; al recargar se ve y no suena; «Todo bien» lo quita; y «Cerrar la cuenta» pregunta
 *      «¿Seguro?», «Ahora no» no cambia nada y «Sí, cerrar» la cierra;
 *   I. «Usar este teléfono» (T-4.64, AC-41.15 y AC-41.16): el teléfono sale del panel con el enlace que da la API del
 *      dueño. Abrirlo pregunta y no cambia nada en la base; «No» deja el código de siempre; el mismo enlace, que nadie
 *      gastó, vuelve a preguntar y «Sí, usarlo» lleva a los nombres y al PIN sin escribir un código. El secreto no queda
 *      en la barra, la página, lo que guarda el navegador, las direcciones pedidas ni en claro en la base; otro teléfono
 *      con ese enlace ve que ya no sirve, y uno nuevo en el teléfono ya autorizado va derecho a los nombres sin gastarse;
 *   J. la tarjeta de una mesa se toca entera: su esquina de abajo, fuera del botón con el nombre, también la abre (T-4.69);
 *   K. con cuatro platillos en la orden y uno recién agotado, «Confirmar mi orden» deja el aviso dentro de la ventana y
 *      sin nada encima, en un teléfono de 390×844 (T-4.69, AC-04.4);
 *   L. con el otro worker 700 ms atrasado (T-4.87, AC-13.4 y AC-40.2), una comanda nueva se ve y suena en menos de 5 s: si
 *      caen en él las dos lecturas (antes, 25 s) y si cae sólo la de las comandas (antes, hasta el siguiente cambio);
 *   M. y al volver la red con ese worker atrasado, la comanda que ya se veía ni desaparece (antes, 25 s) ni suena otra vez;
 *   N. un clic de ratón en «Mi orden» que coincide con un cambio de su número abre «Mi mesa» igual;
 *   O. la línea de una tableta se queda callada después de un latido, sin que nadie la cierre (T-4.89, AC-40.13): una
 *      comanda nueva se ve y suena en menos de 60 s, y otra tableta igual, sin el plazo del silencio, no se entera;
 *   P. y en ese mismo rato, la tablet de la línea sana la ve y suena enseguida, con una lectura de las mesas y una de las
 *      comandas y sin abrir otra línea;
 *   Q. con la línea de una tableta abierta en el worker atrasado (T-4.95, AC-13.2), lo que M no ejerce: al volver la red, y
 *      tras una acción que se perdió, la comanda se ve, desaparece un momento y vuelve, y suena una sola vez.
 *      La de la segunda vuelta es otra comanda, y también suena.
 *   R. en un teléfono táctil, escribir la nota para la cocina y tocar «Confirmar mi orden» sin nada en medio: el personal
 *      la lee en la comanda (T-4.97, AC-10.6). El caso más duro: el toque no le quita el foco al campo.
 *   S. en un teléfono de 390×844, un pedido de doce platillos sin atender va primero y «Atender» se ve sin bajar; con la
 *      pantalla abajo, la llamada de otra mesa sale en la franja sin mover lo que se está viendo, se toca y lleva a ella,
 *      y desde ahí la franja regresa al pedido (T-4.128, AC-13.7, AC-14.2);
 *   T. un pedido que entra mientras se va a tocar «Cerrar todas las cuentas» no mueve el botón (AC-14.2; Safari no ancla
 *      el desplazamiento solo, así que este paso en `MOTOR=webkit` es el que lo prueba);
 *   U. en una mesa que cabe entera, donde no hay qué desplazar: la franja aparece, o se va, y el toque que iba a «Liberar
 *      la mesa» no cae en otro botón (AC-14.2);
 *   V. un doble toque en «Atender» con dos pedidos sin atender no atiende el segundo, que sube bajo el dedo (AC-13.7);
 *   W. un doble toque en la franja, que baja al pedido que no se veía y se va, no atiende el que queda donde ella estaba
 *      (AC-13.7, AC-14.2);
 *   X. con la página bajada, otra persona atiende y la franja se va: el toque que iba a ella no cae en el botón que
 *      tapaba, aunque nada se haya corrido (AC-14.2);
 *   Y. atender con el teclado deja el foco en «Servida», aunque la comanda baje debajo del otro pedido (AC-13.7);
 *   Z. con esa mesa abierta en un teléfono de 390×844, «Atender» del otro pedido sigue a la vista y «Servida» dice cuándo
 *      se toca (AC-13.7, AC-13.8); «Turno» lleva al turno, recargar ahí da la app y no un 404, «atrás» vuelve a la mesa y
 *      «← Mesas» lleva a la lista, y dos toques seguidos en «Mesas» no pasan de ella (T-4.129);
 *   AA. en «Agotado», tocar el nombre, en cualquier punto de su ancho, dice los alérgenos, qué lleva y que se pregunte en
 *      la cocina, sin mover el nombre ni su interruptor y sin pedir nada: a 390, 360 y 320 px y a 320 con la letra al
 *      200 %, con el nombre más largo que admite el contrato y con un solo platillo en la lista. Ningún doble toque, al
 *      abrir o al cerrar con la hoja hasta el final, marca un platillo. Si la ficha no cabe abajo, la fila sube lo justo y
 *      se lee entera; y con el teclado abierto (de mentira) una búsqueda corta no se desplaza al vacío (T-4.83, AC-47.19).
 *   AB. con los textos legales publicados, en un teléfono de 390×844 y en su propio servidor (T-4.115, AC-49.13): el
 *      aviso corto llega con los nombres sin mover el teclado del PIN respecto a con los textos apagados; «Aviso de
 *      privacidad» abre el completo en una hoja sin perder el nombre ni los dígitos, y se entra igual;
 *   AC. con doce nombres en un teléfono de 390×664 y los textos publicados, al tocar el último nombre el teclado empieza
 *      arriba con sus diez cifras a la vista, «Atrás» deja los nombres arriba, y a 320×568 con la letra al doble el saludo
 *      queda a la vista (T-4.115).
 *   AD. los avisos en un aparato del personal (T-4.71, AC-45.34 a AC-45.36): la app enlaza el manifiesto del personal y
 *      la carta el suyo; la tarjeta llega después de las mesas y el toque que iba a una no la abre ni pide el permiso, que
 *      sólo se pide al tocar «Activar avisos»; como es un Android, recién activado dice lo de la batería y al volver a
 *      Mesas lo guarda bajo «¿Tarda en avisar?» (T-4.126); la de prueba se enseña, la de comandas
 *      sustituye a la anterior, tocarla abre la mesa (con la ventana abierta y sin ella), «Salir» cierra la sesión del
 *      aparato sin soltar su suscripción, otro toque pide el PIN y después enseña la mesa, y quien entra recibe sin
 *      activar otra vez hasta que toca «Quitar». El servicio de push no se llama (`avisos-de-guion.mjs`). Sólo en
 *      Chromium, y con el entero.
 *   AE. en los dos motores, la tarjeta de los avisos que llega con las mesas ya pintadas: a la vista las baja, y el toque que
 *      cae donde ahora hay otra mesa no abre nada; con la página bajada nada se mueve y el toque abre la suya (AC-45.35).
 *
 * El primer aparato (el que corre A y B) se autoriza igual antes de A, sin contar como paso.
 */
import { notasDeLaCampana } from './campana.mjs';
import {
  BARRA,
  abrirIntermediario,
  abrirMiCuenta,
  abrirMiMesa,
  abrirNavegador,
  arrancarAtrasada,
  ATRASO_DEL_AVISO_MS,
  callarTrasUnLatido,
  ComensalHttp,
  confirmarMiOrden,
  desviarLecturas,
  enSuMemoria,
  esperar as espera,
  esperarA,
  hastaQueSeAsiente,
  limpio,
  MI_MESA,
  ESPERA_DE_LA_PAGINA_MS,
  paginaAbierta,
  pedir,
  PersonalDeGuion,
  PIN_DESARROLLO as PIN,
  prepararServidor,
  resumirMotor,
  saltar,
  secreto,
  sinEnterarse,
  sinPlazoDeSilencio,
  SLUG,
  TEXTOS_ENCENDIDOS,
  unirseEnPantalla,
  volverAlMenu,
  WEBKIT,
  abrirCantidadYNota,
} from './comun.mjs';
import { abrirTabletaAtrasada } from './linea-atrasada.mjs';
import { vigilarTelefono } from './lo-que-vio.mjs';
import { AGENTE_ANDROID, entregador, enviosDe, estaSuscrito, notificaciones, pushSimulado, suscripcionDeGuion, tocar } from './avisos-de-guion.mjs';

const CODIGO_DE_APARATO = /[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}/;
let servidor;
const resultados = [];
/** Cuántos pasos corre este guion, corridos más saltados: si no salen éstos, está en rojo. Quien añade uno, cambia el número. */
const PASOS = 32;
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

/** Cuántas notas trae cada aviso sonoro, y cuántas pide la app del personal. */
const { length: NOTAS } = await notasDeLaCampana();
function contarTonos() {
  window.__tonos = 0;
  const crear = window.AudioContext?.prototype.createOscillator;
  if (crear) {
    window.AudioContext.prototype.createOscillator = function () {
      window.__tonos += 1;
      return crear.call(this);
    };
  }
}

/** De un aparato sin autorizar a las mesas: el dueño lo aprueba y la persona entra con su PIN. */
async function entrarEnTableta(pagina, origen, aparato, persona) {
  await pagina.goto(`${origen}/staff/${SLUG}`);
  await aprobarEnElPanel(pagina, aparato);
  await pagina.getByRole('heading', { name: '¿Quién eres?' }).waitFor({ timeout: 15_000 });
  await pagina.getByRole('button', { name: `Entrar como ${persona}` }).click();
  for (const d of PIN) await pagina.getByRole('button', { name: d, exact: true }).click();
  await hastaQueSeAsiente(pagina, () => pagina.getByRole('button', { name: 'Entrar', exact: true }).click());
  await pagina.getByRole('heading', { name: 'Mesas' }).waitFor();
}

const RUTA_LINEA = '/api/v1/op/eventos';
const ATRASO_DE_Q_MS = 1500;

/**
 * O y P. A dos tabletas se les calla la línea después de un latido; a una se le quitó además el plazo del silencio, y es
 * quien prueba que la línea de verdad estaba callada. La sana es la de la barra (`pagina`). `confirmar` manda la comanda
 * nueva de la mesa `numero`, que no debe tener ninguna lista al empezar.
 */
async function lineaCallada(navegador, pagina, numero, confirmar) {
  // Las llaves de «Dar entrada» de los pasos de antes vencen a los 3 min, y eso cambia las mesas sin que nadie avise: si una
  // vencía entre la lectura y el `hola`, la tableta leía otra vez, con razón, y la cuenta de O salía mal.
  servidor.sql('update llave_mesa set vence_en = now() where vence_en > now()');
  const inter = await abrirIntermediario(servidor, RUTA_LINEA);
  const tableta = async (aparato, persona, preparar) => {
    const contexto = await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 820, height: 1180 } });
    await contexto.addInitScript(contarTonos);
    await preparar?.(contexto);
    const suya = await contexto.newPage();
    await entrarEnTableta(suya, inter.origen, aparato, persona);
    if (!(await esperarA(() => inter.lineas.length > 0, { plazo: 8000 }))) throw new Error('La tableta no abrió su línea.');
    return { contexto, pagina: suya, linea: inter.lineas.at(-1) };
  };
  const callada = await tableta('Tableta de la terraza', 'Lupita');
  const control = await tableta('Tableta de control', 'Marisol', sinPlazoDeSilencio);
  if (callada.linea === control.linea) throw new Error('La tableta de control no abrió su línea.');
  const todas = { callada, sana: { pagina }, control };
  for (const t of Object.values(todas)) {
    t.pide = [];
    t.pagina.on('request', (p) => {
      const una = { ruta: new URL(p.url()).pathname, t: Date.now(), vio: p.headers()['if-none-match'], espera: p.headers()['x-carta-version'], estado: 'sin respuesta' };
      t.pide.push(una);
      if (/\/op\/(mesas|comandas)$/.test(una.ruta)) p.response().then((r) => r && Object.assign(una, { estado: r.status(), trajo: r.headers()['x-carta-version'] ?? r.headers().etag }), () => undefined);
    });
    t.laVe = () => t.pagina.getByRole('button', { name: new RegExp(`^Mesa ${numero},`) }).getByText(/^Comanda lista/).first().isVisible();
    t.tonos = () => t.pagina.evaluate(() => window.__tonos);
    await t.pagina.mouse.click(5, 5); // sin un toque desde su última carga, el navegador no la deja sonar
  }
  const latieron = await callarTrasUnLatido([callada.linea, control.linea]);
  for (const t of Object.values(todas)) t.sonaba = await t.tonos();
  const vacias = !(await Promise.all(Object.values(todas).map((t) => t.laVe()))).some(Boolean);
  const antes = Date.now();
  await confirmar();
  const t0 = Date.now();
  const mirar = async (t) => {
    const tardo = { ver: null, sonar: null };
    await esperarA(
      async () => {
        if (tardo.ver === null && (await t.laVe())) tardo.ver = Date.now() - t0;
        if (tardo.sonar === null && (await t.tonos()) > t.sonaba) tardo.sonar = Date.now() - t0;
        return tardo.ver !== null && tardo.sonar !== null;
      },
      { plazo: 62_000, paso: 50 },
    );
    return tardo;
  };
  const [laCallada, laSana] = await Promise.all([mirar(callada), mirar(todas.sana)]);
  await espera(2000);
  const elControlLaVio = await control.laVe();
  const quitados = await control.pagina.evaluate(() => window.__plazosQuitados);
  const cuenta = (t) => Object.fromEntries(['mesas', 'comandas', 'eventos'].map((que) => [que, t.pide.filter((p) => p.ruta === `/api/v1/op/${que}` && p.t >= antes).length]));
  const [pidioCallada, pidioSana] = [cuenta(callada), cuenta(todas.sana)];
  const ejercido = latieron && vacias && callada.linea.tragado > 0 && control.linea.tragado > 0 && quitados > 0 && !elControlLaVio;
  const cuentas = `callada ${JSON.stringify({ ...laCallada, ...pidioCallada })}, sana ${JSON.stringify({ ...laSana, ...pidioSana })}, el control la vio: ${elControlLaVio}`;
  if (process.env.VERBOSO) console.log(limpio(`  ${cuentas}`));
  const detalle = `${ejercido ? '' : `no se ejerció el silencio (latieron ${latieron}, sin comanda al empezar ${vacias}, tragado ${callada.linea.tragado} y ${control.linea.tragado}, plazos quitados ${quitados}): `}${cuentas}`;
  /** Quién pidió qué, y por qué: cada lectura con lo que decía y lo que trajo, y lo que dijo la línea nueva. Las versiones, por orden. */
  const versiones = [];
  const cual = (v) => {
    if (!v) return '—';
    const pelada = v.replace(/^W\/|"/g, '');
    if (!versiones.includes(pelada)) versiones.push(pelada);
    return `v${versiones.indexOf(pelada) + 1}`;
  };
  const secuencia = (t, lineas = []) =>
    [
      ...t.pide.filter((p) => p.t >= antes && p.ruta.startsWith('/api/v1/op/')).map((p) => ({ t: p.t, que: `${p.ruta.split('/').pop()}${p.ruta === RUTA_LINEA ? ' se abre' : ` ${p.estado}: tenía ${cual(p.vio)}, espera ${cual(p.espera)}, trajo ${cual(p.trajo)}`}` })),
      ...lineas.flatMap((l) => l.dijo.filter((m) => m.t >= antes).map((m) => ({ t: m.t, que: `la línea dice ${m.evento} ${cual(m.version)}` }))),
    ]
      .sort((x, y) => x.t - y.t)
      .map(({ t: hora, que }) => `+${hora - t0} ms ${que}`)
      .join('; ');
  const secuencias = `\n  callada: ${secuencia(callada, inter.lineas.filter((l) => l !== callada.linea && l !== control.linea))}\n  sana: ${secuencia(todas.sana)}`;
  if (process.env.VERBOSO) console.log(limpio(secuencias.slice(1)));
  const antesDe = (ms, t) => t.ver !== null && t.ver < ms && t.sonar !== null && t.sonar < ms;
  const una = (c) => c.mesas === 1 && c.comandas === 1;
  anotar(
    'O. con la línea callada después de un latido, una comanda nueva se ve y suena en menos de 60 s, con una lectura y otra línea',
    ejercido && antesDe(60_000, laCallada) && una(pidioCallada) && pidioCallada.eventos === 1 && callada.linea.cerrada,
    detalle + secuencias,
  );
  // Dos, si la primera la contestó el worker al que todavía no le había llegado el aviso (AC-40.2).
  const laDeUnCambio = [1, 2].includes(pidioSana.mesas) && pidioSana.comandas === pidioSana.mesas;
  anotar('P. con la línea sana, en ese mismo rato, se ve y suena enseguida, sólo con lo que pide un cambio y ninguna línea más', antesDe(5000, laSana) && laDeUnCambio && pidioSana.eventos === 0, detalle + secuencias);
  await callada.contexto.close();
  await control.contexto.close();
  inter.dejar();
}

/** La pantalla entra creciendo (0.96 → 1) y las letras pueden llegar tarde: se mide ya quieta, o todo sale de otro tamaño. */
const asentada = (pagina) =>
  pagina.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {})));
  });

/** AB. Un teléfono nuevo de 390×844 hasta el teclado del PIN de Marisol en `srv`. */
async function hastaElPin(navegador, srv) {
  const contexto = await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 }, ...(WEBKIT && { serviceWorkers: 'block' }) });
  const pagina = await contexto.newPage();
  const avisos = [];
  pagina.on('request', (r) => r.url().endsWith(`/op/personal/${SLUG}/aviso`) && avisos.push(r.url()));
  await pagina.goto(`${srv.origen}/staff/${SLUG}`);
  await pagina.getByRole('img', { name: /^Código QR de / }).waitFor({ timeout: 8000 });
  const codigo = (await pagina.locator('body').innerText()).match(CODIGO_DE_APARATO)?.[0];
  await srv.aprobarAparato(secreto(codigo, 'codigo-de-aparato'), 'Teléfono del aviso');
  await pagina.getByRole('heading', { name: '¿Quién eres?' }).waitFor({ timeout: 15_000 });
  const enNombres = await pagina.locator('body').innerText();
  await pagina.getByRole('button', { name: 'Entrar como Marisol' }).click();
  const uno = pagina.getByRole('button', { name: '1', exact: true });
  await uno.waitFor();
  await asentada(pagina);
  return { contexto, pagina, avisos, enNombres, tecla: await uno.boundingBox() };
}

/** AB. El aviso de quien atiende con los textos publicados: necesita su propio servidor. */
async function avisoDelPersonal(navegador) {
  const publicado = await prepararServidor({ entorno: TEXTOS_ENCENDIDOS, workers: 1 });
  try {
    const sin = await hastaElPin(navegador, servidor);
    const con = await hastaElPin(navegador, publicado);
    const { pagina } = con;
    const faltas = [];
    const corto = 'Tus datos en este aparato';
    if (!con.enNombres.includes(corto) || !con.enNombres.includes('Texto en revisión')) faltas.push('el aviso corto no está con los nombres');
    if (sin.enNombres.includes(corto) || (await sin.pagina.getByRole('button', { name: 'Aviso de privacidad' }).count()) !== 0) faltas.push('con los textos apagados sale el aviso');
    if (JSON.stringify(con.tecla) !== JSON.stringify(sin.tecla)) faltas.push(`el teclado se movió: ${JSON.stringify(sin.tecla)} → ${JSON.stringify(con.tecla)}`);
    if (con.avisos.length !== 0) faltas.push('el completo se pidió sin tocarlo');
    for (const d of PIN.slice(0, 2)) await pagina.getByRole('button', { name: d, exact: true }).click();
    const abrir = pagina.getByRole('button', { name: 'Aviso de privacidad' });
    await abrir.click();
    const hoja = pagina.getByRole('dialog', { name: 'Aviso de privacidad' });
    await hoja.getByRole('heading', { name: '1. Quién es responsable' }).waitFor({ timeout: 8000 });
    await asentada(pagina); // la hoja entra desde 40 px más abajo
    if (/\[|\]/.test(await hoja.innerText())) faltas.push('el completo enseña un hueco sin llenar');
    const revision = await hoja.getByText('Texto en revisión: todavía no vale.').boundingBox();
    const aire = (await hoja.getByRole('heading').nth(1).boundingBox()).y - (revision.y + revision.height);
    if (aire < 12) faltas.push(`«Texto en revisión» va pegado al título del aviso: ${aire.toFixed(1)} px`);
    const ancho = await pagina.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (ancho > 1) faltas.push(`la página desborda ${ancho} px`);
    await hoja.getByRole('button', { name: 'Cerrar' }).click();
    await hoja.waitFor({ state: 'detached' });
    if ((await pagina.getByRole('img', { name: '2 dígitos tecleados' }).count()) !== 1) faltas.push('se perdieron los dígitos');
    if ((await pagina.getByRole('heading', { name: 'Hola, Marisol' }).count()) !== 1) faltas.push('se perdió el nombre elegido');
    for (const d of PIN.slice(2)) await pagina.getByRole('button', { name: d, exact: true }).click();
    await pagina.getByRole('button', { name: 'Entrar', exact: true }).click();
    await pagina.getByRole('heading', { name: 'Mesas' }).waitFor();
    await Promise.all([sin.contexto.close(), con.contexto.close()]);
    anotar('AB. con los textos publicados, el aviso del PIN no mueve el teclado y el completo se abre sin perder nada', faltas.length === 0, faltas.join('; '));
    await muchosNombres(navegador, publicado);
  } finally {
    await publicado.detener();
  }
}

/** AC. Con muchos nombres, el desplazamiento de la lista no puede dejar el teclado fuera de la pantalla. */
async function muchosNombres(navegador, srv) {
  srv.sql(
    "insert into personal_restaurante (id, restaurante_id, nombre, rol, pin_hash) select gen_random_uuid(), restaurante_id, 'Persona ' || n, 'mesero', pin_hash from personal_restaurante, generate_series(1, 9) n where nombre = 'Marisol'",
  );
  const { contexto, pagina } = await hastaElPin(navegador, srv);
  await pagina.setViewportSize({ width: 390, height: 664 });
  const faltas = [];
  await pagina.getByRole('button', { name: 'Atrás' }).click();
  const nombres = pagina.getByRole('button', { name: /^Entrar como / });
  if ((await nombres.count()) !== 12) faltas.push(`se esperaban 12 nombres y hay ${await nombres.count()}`);
  const tocarElUltimo = async () => {
    await nombres.last().scrollIntoViewIfNeeded();
    const antes = await pagina.evaluate(() => window.scrollY);
    if (antes <= 0) faltas.push('la lista no se desplazó: la medida no prueba nada');
    await nombres.last().click();
    await pagina.getByRole('button', { name: '1', exact: true }).waitFor();
    await asentada(pagina);
  };
  await tocarElUltimo();
  let fuera = 0;
  for (const d of '1234567890') {
    const caja = await pagina.getByRole('button', { name: d, exact: true }).boundingBox();
    if (caja.y < 0 || caja.y + caja.height > 664) fuera += 1;
  }
  if (fuera) faltas.push(`${fuera} de las 10 cifras quedan fuera de la pantalla`);
  await pagina.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await pagina.getByRole('button', { name: 'Atrás' }).click();
  await nombres.first().waitFor();
  const alVolver = await pagina.evaluate(() => window.scrollY);
  if (alVolver !== 0) faltas.push(`«Atrás» deja los nombres desplazados ${alVolver} px`);

  await pagina.setViewportSize({ width: 320, height: 568 });
  await pagina.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'));
  await tocarElUltimo();
  const saludo = await pagina.getByRole('heading', { name: /^Hola, / }).boundingBox();
  if (saludo.y < 0 || saludo.y + saludo.height > 568) faltas.push(`a 320×568 con la letra al doble el saludo queda fuera: y=${saludo.y.toFixed(0)}`);
  await contexto.close();
  anotar('AC. con doce nombres el teclado empieza arriba, con sus diez cifras a la vista, y «Atrás» también', faltas.length === 0, faltas.join('; '));
}

/** La que pregunta la tarjeta de los avisos: retenida, la tarjeta llega cuando las mesas ya están. */
const LO_QUE_SABE = '**/api/v1/op/avisos/este';

/**
 * AE. La tarjeta de los avisos llega con las mesas ya pintadas. Con ella a la vista las baja, y un toque en el lugar donde
 * ahora hay otra mesa no abre nada; con la página bajada nada se mueve y el toque abre la suya. En los dos motores: la
 * compensación va a mano, porque Safari no ancla el desplazamiento. Sirve cualquier cosa que diga la tarjeta: sin permiso
 * que pedir (Chromium reducido) o sin avisos en el navegador (WebKit).
 */
async function tarjetaQueLlegaTarde(pagina) {
  const APP = `${servidor.origen}/staff/${SLUG}`;
  const mesas = pagina.getByRole('button', { name: /^Mesa \d+,/ });
  const tarjeta = pagina.getByLabel('Avisos en este aparato');
  /** Las mesas enteras dentro de la ventana: cómo se llama cada una y dónde cae el dedo. */
  const aLaVista = () =>
    mesas.evaluateAll((botones) =>
      botones.flatMap((b) => {
        const r = b.closest('section').getBoundingClientRect();
        return r.top >= 0 && r.bottom <= innerHeight ? [{ nombre: b.getAttribute('aria-label'), x: r.left + r.width / 2, y: r.top + r.height / 2 }] : [];
      }),
    );
  /** Abre la app con la tarjeta retenida, la suelta y devuelve dónde estaban las mesas justo antes. */
  const conLaTarjetaTarde = async (bajar) => {
    let soltar;
    const retenida = new Promise((listo) => (soltar = listo));
    await pagina.unroute(LO_QUE_SABE);
    await pagina.route(LO_QUE_SABE, async (ruta) => {
      await retenida;
      await ruta.continue();
    });
    await pagina.goto(APP);
    await mesas.last().waitFor();
    if (bajar) await pagina.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await espera(700);
    const antes = await aLaVista();
    await pagina.evaluate(() => {
      const mirar = new MutationObserver(() => {
        if (!document.querySelector('[aria-label="Avisos en este aparato"]')) return;
        window.__llegoLaTarjeta = performance.now();
        mirar.disconnect();
      });
      mirar.observe(document.body, { childList: true, subtree: true });
      window.addEventListener('click', () => (window.__primerToque ??= performance.now()), true);
    });
    soltar();
    await tarjeta.waitFor();
    return antes;
  };
  const sigueEnLaLista = () => new URL(pagina.url()).pathname === `/staff/${SLUG}`;
  const tardoElToque = () => pagina.evaluate(() => window.__primerToque - window.__llegoLaTarjeta);

  await pagina.setViewportSize({ width: 390, height: 844 });
  let [otra, tardo, abrio, despues] = [null, Infinity, false, false];
  // En una máquina lenta el toque puede caer cuando la espera ya pasó: eso no prueba nada, y se repite.
  for (let intento = 0; intento < 4 && !(otra && tardo < 500); intento++) {
    const antes = await conLaTarjetaTarde(false);
    otra = await pagina.evaluate(
      (puntos) => puntos.find(({ nombre, x, y }) => /^Mesa \d+,/.test(document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label') ?? '') && document.elementFromPoint(x, y).closest('button').getAttribute('aria-label') !== nombre) ?? null,
      antes,
    );
    if (!otra) continue;
    await pagina.mouse.click(otra.x, otra.y);
    tardo = await tardoElToque();
    await espera(300);
    abrio = !sigueEnLaLista();
    await espera(500);
    await pagina.mouse.click(otra.x, otra.y);
    despues = await pagina.waitForURL('**/mesa/*', { timeout: 4000 }).then(() => true, () => false);
  }

  await pagina.setViewportSize({ width: 390, height: 500 });
  const antes = await conLaTarjetaTarde(true);
  const quieta = antes.at(-1);
  const [ahora, arriba] = [(await aLaVista()).find((m) => m.nombre === quieta.nombre), (await tarjeta.boundingBox()).y];
  const corrido = ahora ? Math.abs(ahora.y - quieta.y) : Infinity;
  await pagina.mouse.click(quieta.x, quieta.y);
  const numero = /\d+/.exec(quieta.nombre)[0];
  const abreLaSuya = await pagina.getByRole('heading', { name: `Mesa ${numero}`, exact: true }).waitFor({ timeout: 4000 }).then(() => true, () => false);
  await pagina.unroute(LO_QUE_SABE);
  anotar(
    'AE. la tarjeta de los avisos llega después de las mesas: el toque no cae en otra, y con la página bajada nada se mueve',
    otra !== null && tardo < 500 && !abrio && despues && arriba < 0 && corrido <= 1 && abreLaSuya,
    `tocado a los ${Math.round(tardo)} ms donde ahora hay otra mesa ${otra !== null}, abrió ${abrio}, después responde ${despues}; bajada: tarjeta en ${Math.round(arriba)}, corrido ${corrido} px, abre la suya ${abreLaSuya}`,
  );
}

/** La carpeta del worker de avisos del personal. */
const ALCANCE = '/staff/_avisos/';

/**
 * Antes de un toque en `punto`: qué hay ahí y a quién le llegan el `pointerdown` y el `click` de ese toque. Devuelve cómo
 * decirlo, que sólo se usa si el paso falla: en WebKit hubo 6 toques de 2400 a los que la franja, puesta y quieta, no
 * respondió, y no se sabe adónde fueron (T-4.137).
 */
const seguirElToque = async (pagina, punto) => {
  await pagina.evaluate(([x, y]) => {
    const de = (el) => (el?.closest('[data-franja]') ? 'la franja' : `${el?.tagName} «${el?.textContent.trim().slice(0, 30)}»`);
    const seguido = (window.elToque = { habia: de(document.elementFromPoint(x, y)), llego: [] });
    for (const tipo of ['pointerdown', 'click']) {
      document.addEventListener(tipo, (e) => seguido.llego.push(`${tipo}${e.defaultPrevented ? ' frenado' : ''} en ${de(e.target)}`), { capture: true, once: true });
    }
  }, punto);
  return () => pagina.evaluate(([x, y]) => `en ${Math.round(x)},${Math.round(y)} había ${window.elToque.habia}, le llegó ${window.elToque.llego.join(' y ') || 'nada'}`, punto);
};

/**
 * Espera a que la franja diga `frase` y lleve 700 ms sin cambiar. Puede irse y volver después de verla por primera vez, y
 * recién puesta ignora el toque 600 ms: contando desde que se vio, parte de los toques caía dentro de esa guarda (T-4.137).
 */
const franjaQuieta = (pagina, frase) =>
  pagina.evaluate(
    (texto) =>
      new Promise((listo, mal) => {
        const firma = () => [...document.querySelectorAll('[data-franja], [data-empuja]')].map((n) => `${n.textContent} ${Math.round(n.getBoundingClientRect().height)}`).join(' | ');
        let ahora = firma();
        let desde = performance.now();
        const mirar = () => {
          const otra = firma();
          if (otra !== ahora) [ahora, desde] = [otra, performance.now()];
        };
        const cambios = new MutationObserver(mirar);
        cambios.observe(document.body, { childList: true, subtree: true, characterData: true });
        const limite = performance.now() + 15_000;
        const reloj = setInterval(() => {
          mirar();
          const quieta = ahora.includes(texto) && performance.now() - desde > 700;
          if (!quieta && performance.now() < limite) return;
          clearInterval(reloj);
          cambios.disconnect();
          if (quieta) listo();
          else mal(new Error(`la franja no quedó quieta con «${texto}»: «${ahora}»`));
        }, 100);
      }),
    frase,
  );

/** En cada página: los `href` que ha tenido su enlace al manifiesto desde que se empezó a leer el HTML. */
const anotarManifiestos = () => {
  window.__enlazados = [];
  new MutationObserver((cambios) => {
    for (const c of cambios) {
      if (c.type === 'attributes' && c.oldValue && c.target.matches('link[rel="manifest"]')) window.__enlazados.push(c.oldValue);
    }
    for (const l of document.querySelectorAll('link[rel="manifest"]')) window.__enlazados.push(l.getAttribute('href'));
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['href'], attributeOldValue: true });
};

/** AD. Los avisos en el aparato. Va con su propio navegador: el reducido de Playwright niega siempre las notificaciones. */
async function avisosEnElAparato(mesa) {
  const ORIGEN = servidor.origen;
  const APP = `${ORIGEN}/staff/${SLUG}`;
  const navegador = await abrirNavegador({ channel: 'chromium' });
  try {
    const contexto = await navegador.newContext({ locale: 'es-MX', reducedMotion: 'reduce', viewport: { width: 390, height: 844 }, userAgent: AGENTE_ANDROID });
    contexto.setDefaultTimeout(15_000);
    const telefono = suscripcionDeGuion('https://fcm.googleapis.com/fcm/send/');
    await contexto.addInitScript(pushSimulado, telefono);
    await contexto.addInitScript(anotarManifiestos);
    const pagina = await contexto.newPage();
    const cdp = await contexto.newCDPSession(pagina);
    const envioA = enviosDe(servidor);
    const se = (promesa) => promesa.then(() => true, () => false);
    const mesas = pagina.getByRole('heading', { name: 'Mesas' });
    const nombres = pagina.getByRole('heading', { name: '¿Quién eres?' });
    const deLaMesa = pagina.getByRole('heading', { name: `Mesa ${mesa.numero}`, exact: true });
    const activarBoton = pagina.getByRole('button', { name: 'Activar avisos' });
    const teAvisa = pagina.getByText('Este aparato te avisa', { exact: true });
    const conPin = async (persona) => {
      await pagina.getByRole('button', { name: `Entrar como ${persona}` }).click();
      for (const d of PIN) await pagina.getByRole('button', { name: d, exact: true }).click();
      await pagina.getByRole('button', { name: 'Entrar', exact: true }).click();
    };
    const registrado = () => pagina.evaluate(async (alcance) => (await navigator.serviceWorker.getRegistrations()).some((r) => r.scope.endsWith(alcance)), ALCANCE);
    /** El manifiesto que tiene el navegador, no el que dice el `href`; y todos los que la página llegó a enlazar. */
    const manifiesto = async () => {
      const { url, data } = await cdp.send('Page.getAppManifest');
      const enlazados = await pagina.evaluate(() => [document.querySelectorAll('link[rel="manifest"]').length, ...new Set(window.__enlazados)]);
      return JSON.stringify([url ? new URL(url).pathname : '', data ? JSON.parse(data).start_url : '', ...enlazados]);
    };
    const suyo = (ruta, inicio) => JSON.stringify([ruta, inicio, 1, ruta]);
    const DE_LA_CARTA = suyo('/manifest.webmanifest', '/');
    const suscripciones = () => servidor.sql('select count(*) from suscripcion_personal');
    // Con la sesión cerrada se vacía la hora de emisión, no quién fue el último.
    const sesionAbierta = () =>
      servidor.sql(`select coalesce((select p.nombre from aparato_personal a join personal_restaurante p on p.id = a.ultima_persona_id where a.nombre = 'Teléfono con avisos' and a.sesion_emitida_en is not null), 'nadie')`);
    const enseñadas = () => pagina.evaluate(notificaciones, ALCANCE);
    /** La tarjeta que acaba de llegar o de cambiar ignora los toques 600 ms, como lo recién movido (T-4.128). */
    const tocarYaQuieta = async (boton) => {
      await boton.waitFor();
      await espera(700);
      await boton.click();
    };

    await pagina.goto(APP);
    await aprobarEnElPanel(pagina, 'Teléfono con avisos');
    await conPin('Marisol');
    await activarBoton.waitFor();
    await espera(1000);
    const alCargar = (await pagina.evaluate(() => Notification.permission === 'default' && window.__pidioPermiso === 0)) && !(await registrado()) && suscripciones() === '0';
    // Safari se queda con el primer enlace que lee: el HTML que llega no puede traer ninguno, ni la página cambiar de uno a
    // otro (T-4.159). Eso último sólo lo dice aquí Chromium; en un iPhone, lo que abre el ícono.
    const html = await (await pagina.request.get(APP, { headers: { accept: 'text/html' } })).text();
    const sinEnlaceEnElHtml = html.includes('<div id="app">') && !/rel="manifest"/.test(html.replace(/<!--[\s\S]*?-->/g, ''));
    const conSuManifiesto = sinEnlaceEnElHtml && (await manifiesto()) === suyo(`/staff/${SLUG}/app.webmanifest`, `/staff/${SLUG}`);
    await pagina.goto(`${ORIGEN}/m/${mesa.codigo}`);
    await pagina.getByRole('heading').first().waitFor();
    await espera(1000);
    // La carta, en el mismo teléfono que ya usó el personal: su manifiesto y ningún permiso pedido (AC-45.35).
    const enLaMesa = (await manifiesto()) === DE_LA_CARTA && (await pagina.evaluate(() => window.__pidioPermiso === 0));
    await pagina.goto(`${ORIGEN}/`);
    await pagina.getByRole('heading', { name: 'Carta' }).waitFor();
    const laCartaElSuyo = enLaMesa && (await manifiesto()) === DE_LA_CARTA;
    // La tarjeta llega cuando las mesas ya están: las empuja, y el toque que iba a una no la abre ni pide el permiso.
    let soltar;
    const retenida = new Promise((listo) => (soltar = listo));
    await pagina.route(LO_QUE_SABE, async (ruta) => {
      await retenida;
      await ruta.continue();
    });
    await pagina.goto(APP);
    const primera = pagina.getByRole('button', { name: /^Mesa \d+,/ }).first();
    await primera.waitFor();
    await espera(700);
    const antes = await primera.boundingBox();
    soltar();
    await activarBoton.waitFor();
    await pagina.mouse.click(antes.x + antes.width / 2, antes.y + antes.height / 2);
    const empuja = (await primera.boundingBox()).y - antes.y;
    await espera(300);
    const noRobaElToque = empuja > 40 && new URL(pagina.url()).pathname === `/staff/${SLUG}` && (await pagina.evaluate(() => window.__pidioPermiso === 0));
    await pagina.unroute(LO_QUE_SABE);

    await contexto.grantPermissions(['notifications'], { origin: ORIGEN });
    const entregar = await entregador(contexto, pagina, ORIGEN, ALCANCE);
    await tocarYaQuieta(activarBoton);
    const activado = (await se(teAvisa.waitFor())) && (await registrado()) && suscripciones() === '1';
    // Recién activado salen abiertos; a una mesa y de vuelta quedan recogidos, y el botón los abre (T-4.126).
    const dondeVa = pagina.getByText(/Ajustes → Aplicaciones → Chrome → Batería → Sin restricciones/);
    const tarda = pagina.getByRole('button', { name: '¿Tarda en avisar?' });
    const abiertos = async () => (await dondeVa.isVisible()) && (await pagina.getByText(/puede tardar un cuarto de hora/).isVisible()) && (await tarda.getAttribute('aria-expanded')) === 'true';
    const bateria = activado && (await abiertos());
    await espera(700);
    await pagina.getByRole('button', { name: /^Mesa \d+,/ }).first().click();
    await pagina.getByRole('button', { name: '← Mesas' }).click();
    await tarda.waitFor();
    const quedanRecogidos = (await dondeVa.count()) === 0 && (await tarda.getAttribute('aria-expanded')) === 'false';
    await tocarYaQuieta(tarda);
    const recogidos = quedanRecogidos && (await abiertos());

    await tocarYaQuieta(pagina.getByRole('button', { name: 'Mandar una de prueba' }));
    const prueba = await envioA(telefono);
    await entregar(prueba);
    const abre = JSON.parse(prueba).notification.navigate;
    const enseña =
      new URL(abre).pathname === `/staff/${SLUG}` && (await esperarA(async () => (await enseñadas()).some((n) => n.titulo === 'Este aparato te avisa'), { plazo: 10_000 }));

    // La de comandas la manda la revisión cada cinco minutos: aquí se entrega como la arma el servidor.
    const mesaId = servidor.sql(`select m.id from mesa m join restaurante r on r.id = m.restaurante_id where r.slug = '${SLUG}' and m.numero = ${mesa.numero}`);
    const RUTA_DE_LA_MESA = `/staff/${SLUG}/mesa/${mesaId}`;
    const ETIQUETA = 'comandas-del-guion';
    const deComandas = (cuerpo) => ({
      web_push: 8030,
      notification: { title: 'Comanda sin atender', body: cuerpo, navigate: `${abre}/mesa/${mesaId}`, tag: ETIQUETA, data: { tipo: 'comandas', acuse: null } },
    });
    const llega = async (cuerpo) => {
      await entregar(deComandas(cuerpo));
      const enseñada = await esperarA(async () => (await enseñadas()).some((n) => n.cuerpo === cuerpo), { plazo: 10_000 });
      if (!enseñada) throw new Error(`La notificación «${cuerpo}» no llegó a enseñarse.`);
    };
    await llega('Mesa 1, hace 10 minutos');
    await llega('Mesas 1 y 2');
    const puestas = await enseñadas();
    const sustituye = puestas.length === 2 && puestas.filter((n) => n.etiqueta === ETIQUETA).map((n) => n.cuerpo).join() === 'Mesas 1 y 2';

    await mesas.waitFor();
    await pagina.evaluate(() => (window.__sinRecargar = true));
    await tocar(contexto, ALCANCE, ETIQUETA);
    const conLaApp =
      (await se(deLaMesa.waitFor())) && new URL(pagina.url()).pathname === RUTA_DE_LA_MESA && (await pagina.evaluate(() => window.__sinRecargar === true));

    await llega('Sin ventana');
    await pagina.goto(`${ORIGEN}/icono.svg`);
    const abiertas = await tocar(contexto, ALCANCE, ETIQUETA);
    const sinLaApp = abiertas.join() === RUTA_DE_LA_MESA;

    await pagina.goto(APP);
    await teAvisa.waitFor();
    await llega('Con la sesión terminada');
    const antesDeSalir = sesionAbierta() === 'Marisol';
    await pagina.getByRole('button', { name: 'Salir', exact: true }).click();
    await nombres.waitFor();
    const salio = antesDeSalir && (await esperarA(() => sesionAbierta() === 'nadie', { plazo: 5000 })) && suscripciones() === '1' && (await pagina.evaluate(estaSuscrito));

    await tocar(contexto, ALCANCE, ETIQUETA);
    await pagina.waitForURL(`${ORIGEN}${RUTA_DE_LA_MESA}`).catch(() => {});
    const pidePin = new URL(pagina.url()).pathname === RUTA_DE_LA_MESA && (await nombres.isVisible()) && (await deLaMesa.count()) === 0;
    await conPin('Chema');
    const despuesLaMesa = await se(deLaMesa.waitFor());

    await pagina.goto(APP); // entra otra persona: la tarjeta ya dice que avisa, sin pedir nada
    const sinActivar = (await se(teAvisa.waitFor())) && (await pagina.evaluate(() => window.__pidioPermiso === 0)) && sesionAbierta() === 'Chema';
    await tocarYaQuieta(pagina.getByRole('button', { name: 'Mandar una de prueba' }));
    const leLlega = await se(envioA(telefono));

    // «Salir» sin red: Carta no se entera y la entrada lo dice; al volver la red se manda solo (AC-45.32).
    const falta = pagina.getByText('Falta avisar a Carta que saliste.');
    await contexto.setOffline(true);
    await pagina.getByRole('button', { name: 'Salir', exact: true }).click();
    const loDice = (await se(falta.waitFor())) && sesionAbierta() === 'Chema';
    await contexto.setOffline(false);
    const salioSolo =
      loDice &&
      (await esperarA(() => sesionAbierta() === 'nadie', { plazo: 10_000 })) &&
      (await se(falta.waitFor({ state: 'detached' }))) &&
      suscripciones() === '1' &&
      (await pagina.evaluate(estaSuscrito));
    await pagina.goto(APP);
    await conPin('Marisol');
    await teAvisa.waitFor();

    await tocarYaQuieta(pagina.getByRole('button', { name: 'Quitar', exact: true }));
    const quitado = (await se(activarBoton.waitFor())) && suscripciones() === '0' && !(await pagina.evaluate(estaSuscrito));
    const sinVetos = (await pagina.evaluate(() => window.__vetado)).length === 0;

    const pasos = { alCargar, conSuManifiesto, laCartaElSuyo, noRobaElToque, activado, bateria, recogidos, enseña, sustituye, conLaApp, sinLaApp, salio, pidePin, despuesLaMesa, sinActivar, leLlega, salioSolo, quitado, sinVetos };
    const fallaron = Object.keys(pasos).filter((k) => !pasos[k]);
    anotar('AD. avisos en el aparato: permiso sólo al tocar, sin robar el toque de una mesa, decir lo de la batería, enseñar, sustituir, tocar, salir (también sin red), entrar otra persona y quitar', fallaron.length === 0, `falló: ${fallaron.join(', ')}`);
  } finally {
    await navegador.close();
  }
}

/**
 * AF. «Pedidos» (T-4.154): dos mesas mandan su pedido; se ven juntas, la más vieja primero; la franja calla lo que se ve y
 * nombra lo que quedó fuera de la vista; y se atiende y se sirve ahí mismo.
 */
async function pedidosJuntos(navegador, salon, platillo) {
  // Los pasos de antes dejan pedidos sin servir: se empieza con la sala libre, cerrando en la base, que es la de este guion.
  const [primera, segunda] = [servidor.mesas()[3], servidor.mesas()[4]];
  servidor.sql(`update sesion_grupal set estado = 'cerrada' where estado <> 'cerrada' and mesa_id in (select m.id from mesa m join restaurante r on r.id = m.restaurante_id where r.slug = '${SLUG}')`);
  const contexto = await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 2600 }, ...(WEBKIT && { serviceWorkers: 'block' }) });
  const pagina = await contexto.newPage();
  await entrarEnTableta(pagina, servidor.origen, 'Teléfono de pedidos', 'Marisol');
  const pestana = pagina.getByRole('button', { name: /^Pedidos/ });
  const cuantos = async () => Number(/\d+/.exec(await pestana.innerText())?.[0] ?? -1);
  const vacia = await pagina.getByRole('button', { name: /^Pedidos\s·\s0$/ }).waitFor({ timeout: 8000 }).then(() => true, () => false);
  await pestana.click();
  const lista = pagina.getByRole('region', { name: 'Pedidos', exact: true });
  await lista.getByRole('heading', { name: 'Pedidos, el que más espera primero', exact: true }).waitFor();

  for (const mesa of [primera, segunda]) {
    const quien = await ComensalHttp.sentar(servidor, salon, mesa);
    await quien.agregar(platillo);
    await quien.confirmar();
    await lista.getByRole('region', { name: `Mesa ${mesa.numero}, comanda 1` }).waitFor({ timeout: 8000 });
  }
  const pedido = (mesa) => lista.getByRole('region', { name: `Mesa ${mesa.numero}, comanda 1` });
  const arriba = async (mesa) => (await pedido(mesa).boundingBox()).y;
  const orden = (await arriba(primera)) < (await arriba(segunda));
  const cuenta = vacia && (await cuantos()) === 2;
  const franja = pagina.locator('[data-franja] button');
  const nombraPedido = async () => ((await franja.count()) > 0 ? /mandó su pedido/.test(await franja.innerText()) : false);
  await espera(2500); // lo que no está pintado cuenta como tapado a los 2 s
  const calla = !(await nombraPedido());

  // Con la pantalla chica y arriba de todo, el último queda fuera de la vista: la franja lo nombra y «Ver» lo trae.
  // El alto sale de dónde cae ese pedido: cuántos caben depende de lo que midan las tarjetas.
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.setViewportSize({ width: 390, height: Math.floor(Math.max(await arriba(primera), await arriba(segunda))) });
  const nombra = await franja.filter({ hasText: 'mandó su pedido' }).waitFor({ timeout: 8000 }).then(() => true, () => false);
  await espera(700);
  await franja.click();
  await espera(700);
  const sigueEnPedidos = new URL(pagina.url()).pathname === `/staff/${SLUG}/pedidos`;

  // Atender deja la tarjeta en su sitio, con «Servida»; servir la saca.
  await pagina.setViewportSize({ width: 390, height: 844 });
  // Al crecer la pantalla la página se acomoda y la franja se va: lo que se corre ignora los toques 600 ms (AC-14.2).
  const atender = pedido(primera).getByRole('button', { name: 'Atender', exact: true });
  await atender.scrollIntoViewIfNeeded();
  await espera(700);
  await atender.click();
  await pedido(primera).getByText('En cocina', { exact: true }).waitFor({ timeout: 8000 });
  await espera(700); // el botón que cambia y lo que se corre ignoran los toques 600 ms (AC-50.32)
  await pedido(primera).getByRole('button', { name: 'Servida', exact: true }).click();
  const salio = await pedido(primera).waitFor({ state: 'detached', timeout: 8000 }).then(() => true, () => false);
  const enLaBase = servidor.sql(`select string_agg(c.estado::text, ',') from comanda c join sesion_grupal s on s.id = c.sesion_id join mesa m on m.id = s.mesa_id join restaurante r on r.id = m.restaurante_id where r.slug = '${SLUG}' and m.numero = ${primera.numero} and s.estado <> 'cerrada'`);
  // La pestaña y «Mesas» se esperan: la cuenta sale de la lectura del piso, y volver con «atrás» tarda (en WebKit, más).
  const aLaVista = (donde) => donde.first().waitFor({ timeout: 8000 }).then(() => true, () => false);
  const queda = await aLaVista(pagina.getByRole('button', { name: /^Pedidos\s·\s1$/ }));

  await pagina.getByRole('button', { name: 'Mesas', exact: true }).click();
  const titulo = pagina.getByRole('heading', { name: 'Mesas', exact: true }).locator('xpath=..');
  const ocupadas = await aLaVista(titulo.getByText(/^\d+ de \d+ ocupadas?$/));
  const gente = await aLaVista(pagina.getByRole('button', { name: new RegExp(`^Mesa ${primera.numero},`) }).locator('xpath=..').getByText(/^1\spersona\s·\s\d+\smin$/));
  await contexto.close();

  const pasos = { orden, cuenta, calla, nombra, sigueEnPedidos, salio, enLaBase: enLaBase === 'servida', queda, ocupadas, gente };
  const fallaron = Object.keys(pasos).filter((k) => !pasos[k]);
  anotar('AF. «Pedidos» junta las mesas, la franja calla lo que se ve, se atiende y se sirve ahí; «Mesas» dice ocupadas y gente', fallaron.length === 0, `falló: ${fallaron.join(', ')}; en la base: ${enLaBase}`);
}

async function main() {
  servidor = await prepararServidor();
  const ORIGEN = servidor.origen;
  // Las cifras las da otro aparato, ya autorizado y con su persona dentro: la pantalla de Marisol no cambia.
  const salon = await PersonalDeGuion.entrar(servidor, { persona: 'Lupita', aparato: 'Teléfono de Lupita' });
  const [mesaA, mesaB, mesaF, mesaG, mesaH] = servidor.mesas();
  const nA = mesaA.numero;
  const nB = mesaB.numero;
  const sentar = (mesa) => ComensalHttp.sentar(servidor, salon, mesa);
  const menu = (await pedir(`${ORIGEN}/api/v1/p/menu/${SLUG}`, { puerto: servidor.puerto })).datos;
  const disponibles = menu.categorias.flatMap((c) => c.platillos).filter((p) => p.disponible !== false);
  const { id: platillo, nombre: nombrePlatillo } = disponibles[0];
  const otroPlatillo = disponibles.find((p) => p.id !== platillo && p.nombre !== nombrePlatillo); // el que se cancela en G

  const navegador = await abrirNavegador();
  const pagina = await (await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 820, height: 1180 }, ...(WEBKIT && { serviceWorkers: 'block' }) })).newPage();
  await pagina.addInitScript(contarTonos);
  /** La app del personal recién abierta, lista para tocar una mesa. */
  const alPiso = () => hastaQueSeAsiente(pagina, () => pagina.goto(`${ORIGEN}/staff/${SLUG}`));
  const tarjeta = (n) => pagina.getByRole('button', { name: new RegExp(`^Mesa ${n},`) });
  const encabezado = (n) => pagina.getByRole('heading', { name: `Mesa ${n}`, exact: true }).locator('xpath=..');
  /** Lo que faltó de E: se apunta y se sigue, para saber todas las fases que fallan y no sólo la primera. */
  const faltan = [];
  const fase = (que, donde, texto) => donde.getByText(texto).first().waitFor({ timeout: 8000 }).catch(() => faltan.push(que));
  const sinFlotante = async (que) => {
    if (/flotante/i.test(await pagina.locator('body').innerText())) faltan.push(`«flotante» a la vista en ${que}`);
  };
  let alFallar = null; // lo pone el paso que tiene algo más que contar que la pantalla principal
  try {
    // La tablet de la barra: sin aparato autorizado, el dueño la aprueba y pasa a la lista de nombres.
    await entrarEnTableta(pagina, ORIGEN, 'Tablet de la barra', 'Marisol');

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
    await pagina.getByRole('button', { name: 'Sí, cerrar', exact: true }).click(); // «¿Seguro?» (AC-30.16)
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
    await alPiso();
    await fase('tarjeta «Ordenando · 1 de 2 listos»', tarjeta(nB), /^Ordenando\s·\s1\sde\s2\slistos$/);
    // J. El botón lleva sólo «Mesa N» y su fase; el resto de la tarjeta lo cubre su `::after`.
    const entera = tarjeta(nB).locator('xpath=..');
    await entera.scrollIntoViewIfNeeded();
    const [suBoton, suTarjeta] = [await tarjeta(nB).boundingBox(), await entera.boundingBox()];
    const esquina = { x: suTarjeta.x + suTarjeta.width - 10, y: suTarjeta.y + suTarjeta.height - 10 };
    const fueraDelBoton = esquina.x > suBoton.x + suBoton.width || esquina.y > suBoton.y + suBoton.height;
    await pagina.mouse.click(esquina.x, esquina.y);
    const abrio = await pagina.getByRole('heading', { name: `Mesa ${nB}` }).waitFor({ timeout: 4000 }).then(() => true, () => false);
    anotar('J. la tarjeta de una mesa se toca entera, también su esquina de abajo, fuera del botón', abrio && fueraDelBoton, `abrió: ${abrio}; fuera del botón: ${fueraDelBoton}`);
    if (!abrio) await tarjeta(nB).click();
    await pagina.getByRole('heading', { name: `Mesa ${nB}` }).waitFor();
    await sinFlotante('una mesa armando');
    await pagina.getByRole('button', { name: 'Mandar la ronda' }).click();
    await pagina.getByLabel('Comanda 1').waitFor({ timeout: 8000 });
    await espera(700); // el pedido recién llegado sube a la cabeza: lo recién movido ignora los toques 600 ms (T-4.128)
    await pagina.getByRole('button', { name: /^Cancelar .* de / }).click();
    await pagina.getByRole('button', { name: 'Cancelar el platillo' }).click();
    await pagina.getByText('(cancelado)').waitFor({ timeout: 8000 });
    anotar('B. mandar la ronda y cancelar un ítem antes de la cocina lo deja «cancelado»', true);
    anotar('E. la tarjeta y el detalle dicen el nombre de cada fase y su reloj, sin «flotante»', faltan.length === 0, `faltó: ${faltan.join('; ')}`);

    // F. La cuenta que cierra el personal se abre sola en el teléfono del comensal. Va con la tablet de la barra, antes de C.
    const cliente = await (await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 } })).newPage();
    cliente.setDefaultTimeout(15_000);
    const suMesa = `${ORIGEN}/m/${mesaF.codigo}`;
    const miCuenta = cliente.getByRole('main', { name: 'Mi cuenta' });
    const seAbre = () => miCuenta.getByRole('heading', { name: 'Marisol cerró tu cuenta.' }).waitFor().then(() => true, () => false);
    const barra = cliente.getByRole('button', { name: /^Mi cuenta · / });
    const elPlatillo = async () => {
      await cliente.getByRole('button', { name: new RegExp(nombrePlatillo) }).first().click();
      await cliente.getByRole('button', { name: /^Agregar · / }).click();
    };
    await cliente.goto(suMesa);
    await unirseEnPantalla(cliente, (await salon.darEntrada(mesaF.numero)).cifras);
    await elPlatillo();
    await cliente.getByRole('button', { name: 'Volver al menú' }).click();
    await confirmarMiOrden(await abrirMiMesa(cliente)); // sólo hay un comensal: sale la comanda
    await cliente.getByRole('button', { name: 'Ver cómo va mi orden' }).waitFor(); // salió la comanda
    await volverAlMenu(cliente);
    await elPlatillo(); // lo de la siguiente ronda se queda sin confirmar, con el detalle abierto

    await alPiso();
    await tarjeta(mesaF.numero).click();
    const cerrarLaSuya = pagina.getByRole('button', { name: /^Cerrar la cuenta de / });
    await cerrarLaSuya.click();

    const alMomento = await seAbre();
    const dice = (await miCuenta.getByText(/Ya no puedes pedir desde tu teléfono/).isVisible()) && (await miCuenta.getByText('Lo que no habías confirmado no se pidió.').isVisible());
    const sinDetalle = await cliente.waitForFunction(() => !location.pathname.includes('/platillo/'), null, { timeout: 5000 }).then(() => true, () => false);
    const foco = await cliente.evaluate(() => document.activeElement?.textContent ?? '');
    const unaSola = (await cliente.locator('main[data-pagina]').count()) === 1 && (await cliente.getByRole('dialog').count()) === 0;
    // «Atrás» la cierra, y no regresa al platillo que tapó: ya no se abre sola. Con tiempo de leerla: a quien sale al instante,
    // porque ya iba saliendo, se le vuelve a abrir.
    await espera(ESPERA_DE_LA_PAGINA_MS);
    await cliente.goBack();
    await espera(500);
    const atras = !new URL(cliente.url()).pathname.includes('/platillo/') && !new URL(cliente.url()).pathname.endsWith('/cuenta');
    const sinPagina = async () => {
      await cliente.goto(suMesa);
      await barra.waitFor();
      await espera(1500);
      return (await cliente.locator('main[data-pagina]').count()) === 0;
    };
    const trasAtras = await sinPagina();

    await cliente.goto('about:blank');
    await pagina.getByRole('button', { name: /^Reabrir la cuenta de / }).click();
    await cerrarLaSuya.waitFor();
    await espera(500);
    await cerrarLaSuya.click();
    await pagina.getByRole('button', { name: /^Reabrir la cuenta de / }).waitFor();
    await cliente.goto(suMesa);
    const otroCierre = await seAbre();
    await cliente.goto(suMesa); // no la ha cerrado: al volver a cargar se abre otra vez
    const trasRecargar = await seAbre();
    if (trasRecargar) {
      await paginaAbierta(cliente, 'Mi cuenta');
      await volverAlMenu(cliente);
    }
    const focoEnLaBarra = await cliente.waitForFunction(() => document.activeElement?.textContent?.startsWith('Mi cuenta'), null, { timeout: 5000 }).then(() => true, () => false);
    const unaVez = await sinPagina();
    const pasos = { alMomento, dice, sinDetalle, foco: foco === 'Marisol cerró tu cuenta.', unaSola, atras, trasAtras, otroCierre, trasRecargar, focoEnLaBarra, unaVez };
    const fallaron = Object.keys(pasos).filter((k) => !pasos[k]);
    anotar('F. la cuenta que cierra el personal se abre sola: al momento, tras recargar, una vez por cierre y al volver', fallaron.length === 0, `falló: ${fallaron.join(', ')}`);

    // G. «Yo pago la de Ana»: la cuenta que quedó en la mesa, con dos teléfonos. Va con la tablet de la barra, antes de C.
    const seFue = await sentar(mesaG); // sin pantalla: pide y luego Marisol deja su cuenta en la mesa
    await seFue.agregar(platillo, 2);
    await seFue.agregar(otroPlatillo.id);
    await seFue.confirmar();
    const telefono = async () => {
      const t = await (await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 320, height: 640 }, serviceWorkers: 'block' })).newPage();
      t.setDefaultTimeout(15_000);
      await t.goto(`${ORIGEN}/m/${mesaG.codigo}`);
      await unirseEnPantalla(t, (await salon.darEntrada(mesaG.numero)).cifras);
      return t;
    };
    const paga = await telefono();
    const mira = await telefono();
    await alPiso();
    await tarjeta(mesaG.numero).click();
    await pagina.getByRole('button', { name: /^Correcciones de / }).first().click(); // quien entró primero
    await pagina.getByRole('dialog').getByRole('button', { name: 'Dejar su cuenta en la mesa' }).click();
    await pagina.getByRole('dialog', { name: 'Dejar su cuenta en la mesa' }).getByRole('button', { name: 'Dejar su cuenta en la mesa' }).click();

    /** En la confirmación: la página y de quién es la cuenta. */
    const confirmacion = async (t) => {
      const hoja = await paginaAbierta(t, 'Pagar otra cuenta');
      const pregunta = await hoja.getByRole('heading', { name: /^¿Pagas tú la cuenta de .+\?$/ }).innerText();
      return { hoja, nombre: pregunta.replace(/^¿Pagas tú la cuenta de /, '').replace(/\?$/, '') };
    };
    const botonDePagar = (hoja) => hoja.getByRole('button', { name: /^Yo pago la de .+\(/ });
    const importeDe = async (hoja) => (await botonDePagar(hoja).innerText()).match(/\(([^)]+)\)/)?.[1];

    // La lectura de la mesa de quien mira se puede retener: lo que sepa entonces se lo tiene que decir el rechazo.
    let retener = false;
    const retenidas = [];
    await mira.route('**/api/v1/p/sesion', (ruta) => (retener ? retenidas.push(ruta) : ruta.continue()));
    const soltar = async () => {
      retener = false;
      await Promise.all(retenidas.splice(0).map((ruta) => ruta.continue().catch(() => {})));
    };

    // Quien mira llega por «Cerrar mi cuenta»: no se la dejan cerrar, y tiene las dos salidas.
    await (await abrirMiMesa(mira)).getByRole('button', { name: /^Yo pago la de / }).waitFor();
    await espera(ESPERA_DE_LA_PAGINA_MS); // si llegó con la página abierta, la movió
    const porCerrar = await abrirMiCuenta(mira);
    await porCerrar.getByRole('region', { name: 'Cuentas que quedaron en la mesa' }).waitFor();
    const sinCerrarTodavia = (await porCerrar.getByRole('button', { name: 'Cerrar mi cuenta' }).count()) === 0;
    const conLlamar = (await porCerrar.getByRole('button', { name: 'Llamar al mesero' }).count()) === 1;
    await porCerrar.getByRole('button', { name: /^Yo pago la de / }).click();
    const enLaDeQuienMira = await confirmacion(mira);

    await (await abrirMiMesa(paga)).getByRole('button', { name: /^Yo pago la de / }).click();
    const enLaDeQuienPaga = await confirmacion(paga);
    const elNombre = enLaDeQuienPaga.nombre;
    const platillos = await enLaDeQuienPaga.hoja.getByRole('list', { name: `Platillos de ${elNombre}` }).innerText();
    const vioLosPlatillos = platillos.includes(nombrePlatillo) && /2 ×/.test(platillos);
    const totalDeAntes = await importeDe(enLaDeQuienPaga.hoja);

    // Marisol cancela uno de los platillos sin que el teléfono de quien mira lo sepa: su toque trae el total del servidor.
    retener = true;
    await alPiso();
    await tarjeta(mesaG.numero).click();
    await pagina.getByRole('button', { name: new RegExp(`^Cancelar ${otroPlatillo.nombre.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} de `) }).click();
    await pagina.getByRole('button', { name: 'Cancelar el platillo' }).click();
    await pagina.getByText('(cancelado)').waitFor({ timeout: 8000 });
    await enLaDeQuienPaga.hoja.getByText(/^El total cambió: ahora son /).waitFor();
    const totalNuevo = await importeDe(enLaDeQuienPaga.hoja);
    await espera(700); // lo recién pintado no responde a un toque
    await botonDePagar(enLaDeQuienMira.hoja).click();
    const vioElTotalNuevo =
      totalNuevo !== totalDeAntes &&
      (await enLaDeQuienMira.hoja.getByText(`El total cambió: ahora son ${totalNuevo}. Revísalo y toca otra vez.`).waitFor({ timeout: 8000 }).then(() => true, () => false));
    await soltar();
    await enLaDeQuienMira.hoja.getByRole('button', { name: `Yo pago la de ${elNombre} (${totalNuevo})` }).waitFor();

    let intentos = 0;
    await paga.route('**/api/v1/p/miembros/*/tomar-cuenta', async (ruta) => {
      intentos += 1;
      if (intentos > 1) return ruta.continue();
      await ruta.fetch(); // el servidor la aplica…
      return ruta.abort('connectionreset'); // …y la respuesta se pierde
    });
    retener = true; // quien mira no llega a saber que la tomaron
    // Y quien paga tampoco puede ver su cuenta: si la viera ya con lo de la otra persona no repetiría nada, y aquí se
    // comprueba que el servidor de verdad contesta 200 a la repetición.
    await paga.route('**/api/v1/p/cuenta', (ruta) => ruta.abort('connectionreset'));
    await espera(700);
    await botonDePagar(enLaDeQuienPaga.hoja).click();
    const comprueba = await paga.getByText(/^No nos llegó la respuesta\. Seguimos intentando/).waitFor({ timeout: 2500 }).then(() => true, () => false);
    const listo = await paga.getByText(`Listo: la cuenta de ${elNombre} ya está en la tuya. Ya puedes cerrar la tuya.`).waitFor({ timeout: 15_000 }).then(() => true, () => false);
    const noDiceQueNo = !/no se (hizo|pudo)|No pudimos completar|sigue como estaba/i.test(await paga.locator('body').innerText());
    await paga.unroute('**/api/v1/p/cuenta');

    const enLaSesion = `with s as (select s.id from sesion_grupal s join mesa m on m.id = s.mesa_id join restaurante r on r.id = m.restaurante_id where r.slug = '${SLUG}' and m.numero = ${mesaG.numero} and s.estado <> 'cerrada'), quienes as (select id, alias, row_number() over (order by unido_en, id) as n from miembro_sesion where sesion_id in (select id from s))`;
    const quienPaga = servidor.sql(`${enLaSesion} select alias from quienes where n = 2`);
    await botonDePagar(enLaDeQuienMira.hoja).click();
    const leeQuienLaPaga = await mira.getByText(`${quienPaga} ya paga la de ${elNombre}.`).waitFor({ timeout: 8000 }).then(() => true, () => false);
    await soltar();
    const sinBoton = await mira.getByRole('button', { name: /^Yo pago la de / }).waitFor({ state: 'detached', timeout: 8000 }).then(() => true, () => false);
    // Sólo lo que sigue en pie: lo cancelado se queda a nombre de quien lo pidió.
    const deQuien = servidor.sql(`${enLaSesion} select string_agg(q.n::text, ',' order by q.n) from reparto_cargo c join item_orden i on i.id = c.item_id join quienes q on q.id = c.miembro_id where i.estado <> 'cancelado_personal'`);
    const cuenta = await paginaAbierta(paga, 'Cerrar mi cuenta');
    await cuenta.getByRole('button', { name: 'Sin propina' }).click();
    await cuenta.getByRole('button', { name: 'Cerrar mi cuenta' }).click();
    const cerro = await paga.getByRole('region', { name: 'Para enseñar al mesero' }).waitFor().then(() => true, () => false);
    const g = { sinCerrarTodavia, conLlamar, vioLosPlatillos, vioElTotalNuevo, comprueba, noDiceQueNo, repitio: intentos === 2, listo, leeQuienLaPaga, sinBoton, cargo: deQuien === '2', cerro };
    const falloG = Object.keys(g).filter((k) => !g[k]);
    anotar('G. «Yo pago la de Ana» con dos teléfonos: el total y quién la paga salen del servidor, una respuesta perdida no dice «no se hizo» y la cuenta se cierra', falloG.length === 0, `falló: ${falloG.join(', ')} (intentos ${intentos}, cargo de ${deQuien})`);

    // H. Una mesa sin movimiento. La hora de su última acción se atrasa en la base: el reloj es el de verdad.
    const h = await sentar(mesaH);
    await h.agregar(platillo);
    await h.confirmar();
    const haceQue = (hace) =>
      servidor.sql(`update sesion_grupal set ultima_accion_en = now() - interval '${hace}' where id = (select s.id from sesion_grupal s join mesa m on m.id = s.mesa_id join restaurante r on r.id = m.restaurante_id where r.slug = '${SLUG}' and m.numero = ${mesaH.numero} and s.estado <> 'cerrada')`);
    const tonos = () => pagina.evaluate(() => window.__tonos);
    const titulo = new RegExp(`^Mesa ${mesaH.numero}: \\d+ min sin moverse$`);
    const aviso = pagina.getByRole('region', { name: 'Sin movimiento' });
    // La primera lectura de las mesas se retiene hasta después del toque que deja sonar: así, algo que sonara al abrir la app
    // se oiría (con el audio bloqueado no dejaría rastro).
    const alaLista = async () => {
      let soltar = () => {};
      const retenida = new Promise((r) => (soltar = r));
      let primera = true;
      let retenidaDeVerdad = false; // que conste: sin retenerla, lo de «al abrir no suena» no prueba nada
      await pagina.route('**/api/v1/op/mesas', async (ruta) => {
        const retener = primera;
        primera = false;
        if (retener) {
          retenidaDeVerdad = true;
          await retenida;
        }
        await ruta.continue();
      });
      await pagina.goto(`${ORIGEN}/staff/${SLUG}`);
      await espera(1000);
      await pagina.mouse.click(5, 5);
      const alTocar = retenidaDeVerdad;
      soltar();
      await tarjeta(mesaH.numero).waitFor();
      await espera(1500); // lo que ya estaba al abrir no suena
      await pagina.unroute('**/api/v1/op/mesas');
      return alTocar;
    };
    const retuvoUna = await alaLista();
    const antes = await tonos();
    await haceQue('79 minutes 50 seconds');
    const enLista = aviso.getByRole('button', { name: titulo });
    const sale = await enLista.waitFor({ timeout: 50_000 }).then(() => true, () => false);
    await espera(1000);
    const sono = (await tonos()) - antes;
    const retuvoOtra = await alaLista();
    const alAbrir = (await enLista.isVisible()) && (await tonos()) === 0;
    await aviso.getByRole('button', { name: `Todo bien en la mesa ${mesaH.numero}` }).click();
    const seQuita = await enLista.waitFor({ state: 'detached', timeout: 8000 }).then(() => true, () => false);
    await haceQue('85 minutes');
    await enLista.waitFor({ timeout: 8000 });
    await espera(800); // una fila que acaba de moverse no atiende el toque (una persona tarda más en verla)
    await enLista.click(); // abre la mesa
    await pagina.getByRole('heading', { name: `Mesa ${mesaH.numero}`, exact: true }).waitFor();
    const porCobrar = await aviso.getByText(/^Falta cobrar \$/).waitFor({ timeout: 8000 }).then(() => true, () => false);
    const sinLiberar = (await aviso.getByRole('button', { name: /Liberar/ }).count()) === 0;
    const seguro = pagina.getByRole('dialog', { name: `¿Seguro? La mesa ${mesaH.numero} ya no podrá pedir más` });
    // Cuentas que ya no están abiertas en la base: cerrar la mesa las mueve todas.
    const cerradas = () => servidor.sql(`select count(*) from miembro_sesion x join sesion_grupal s on s.id = x.sesion_id join mesa m on m.id = s.mesa_id join restaurante r on r.id = m.restaurante_id where r.slug = '${SLUG}' and m.numero = ${mesaH.numero} and s.estado <> 'cerrada' and x.estado = 'cuenta_cerrada'`);
    await aviso.getByRole('button', { name: 'Cerrar la cuenta' }).click();
    await seguro.getByRole('button', { name: 'Ahora no' }).click();
    const nada = cerradas() === '0' && (await aviso.getByText(titulo).isVisible());
    await aviso.getByRole('button', { name: 'Cerrar la cuenta' }).click();
    await seguro.getByRole('button', { name: 'Sí, cerrar' }).click();
    const cerrada = (await pagina.getByRole('button', { name: /^Validar el pago de / }).first().waitFor({ timeout: 8000 }).then(() => true, () => false)) && cerradas() === '1';
    const yaSeMovio = await aviso.waitFor({ state: 'detached', timeout: 8000 }).then(() => true, () => false);
    const pasosH = { lecturaRetenida: retuvoUna && retuvoOtra, sale, unaVez: sono === 2, alAbrir, seQuita, porCobrar, sinLiberar, nada, cerrada, yaSeMovio };
    const falloH = Object.keys(pasosH).filter((k) => !pasosH[k]);
    anotar('H. mesa sin movimiento: suena una vez al cruzar, al abrir no suena, «Todo bien» la reinicia y «Cerrar la cuenta» pregunta antes', falloH.length === 0, `falló: ${falloH.join(', ')} (tonos ${sono})`);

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

    // L. El otro worker todavía no se enteró. Con la foto del piso ya en su memoria (se le lee una vez antes): si no, leería
    // la base. Y si no iba atrasado, o no le tocó ninguna lectura que dijera qué versión espera, el paso no probó nada: rojo.
    const atrasada = await arrancarAtrasada(servidor);
    await pagina.mouse.click(5, 5); // D recargó la página: sin un toque, el navegador no la deja sonar
    const tardanzas = [];
    const pidieron = [];
    for (const [mesaL, rutas] of [[servidor.mesas()[6], ['/api/v1/op/mesas', '/api/v1/op/comandas']], [servidor.mesas()[7], ['/api/v1/op/comandas']]]) {
      const pide = await sentar(mesaL);
      pidieron.push({ mesa: mesaL, pide });
      await pide.agregar(platillo);
      const dejar = await desviarLecturas(servidor, pagina, atrasada, rutas);
      await espera(2000);
      await enSuMemoria(pagina, atrasada, rutas.at(-1));
      await espera(400);
      const sonaba = await pagina.evaluate(() => window.__tonos);
      const { atrasada: ibaAtrasada, en: t0 } = await sinEnterarse({ pagina, otra: atrasada, ruta: rutas.at(-1), dejar, escribir: () => pide.confirmar() });
      const tardo = { ver: null, sonar: null };
      await esperarA(
        async () => {
          if (tardo.ver === null && (await tarjeta(mesaL.numero).getByText(/^Comanda lista/).first().isVisible())) tardo.ver = Date.now() - t0;
          if (tardo.sonar === null && (await pagina.evaluate(() => window.__tonos)) > sonaba) tardo.sonar = Date.now() - t0;
          return tardo.ver !== null && tardo.sonar !== null;
        },
        { plazo: 30_000, paso: 50 },
      );
      tardanzas.push({ ibaAtrasada, leTocaron: dejar.cuantas(), ...tardo });
      await dejar();
    }

    // M. Vuelve la red con la comanda ya en pantalla y las lecturas cayendo en el atrasado, que contesta con lo de antes.
    // Es la segunda ronda de la última mesa de L, con la primera ya servida.
    const { mesa: mesaM, pide: pideM } = pidieron.at(-1);
    const listaM = tarjeta(mesaM.numero).getByText(/^Comanda lista/).first();
    const idM = (await salon.mesa(mesaM.numero)).id;
    /** Lupita sirve lo que la mesa tiene pedido; devuelve si dejó de verse en la barra. */
    const servirLaDeM = async () => {
      const pedida = (await salon.http.pedir('GET', '/comandas')).datos.comandas.find((c) => c.mesa_id === idM);
      for (const paso of ['atender', 'servir']) await salon.http.pedir('POST', `/comandas/${pedida.id}/${paso}`);
      return listaM.waitFor({ state: 'detached', timeout: 8000 }).then(() => true, () => false);
    };
    const servidaM = await servirLaDeM();
    await pideM.agregar(platillo);
    const alAtrasado = ['/api/v1/op/mesas', '/api/v1/op/comandas'];
    await espera(2000);
    for (const ruta of alAtrasado) await enSuMemoria(pagina, atrasada, ruta);
    await espera(400);
    const sonabaM = await pagina.evaluate(() => window.__tonos);
    // La comanda la lee del que va al día: todavía no se desvía nada.
    const { atrasada: ibaAtrasadaM, en: confirmadaM } = await sinEnterarse({ pagina, otra: atrasada, ruta: '/api/v1/op/comandas', escribir: () => pideM.confirmar() });
    const seVioM = await esperarA(() => listaM.isVisible(), { plazo: 5000, paso: 10 }).then(() => Date.now() - confirmadaM, () => null);
    const dejarM = await desviarLecturas(servidor, pagina, atrasada, alAtrasado);
    await pagina.evaluate(() => window.dispatchEvent(new Event('online')));
    const volvioM = Date.now() - confirmadaM;
    let sinVerseM = 0;
    while (Date.now() - confirmadaM < 4000) {
      if (!(await listaM.isVisible())) sinVerseM += 1;
      await espera(25);
    }
    const sonoM = (await pagina.evaluate(() => window.__tonos)) - sonabaM;
    await dejarM();
    // Si la red «volvió» cuando el atrasado ya se había enterado, el paso tampoco probó nada.
    const ejercidoM = ibaAtrasadaM && dejarM.cuantas() > 0 && volvioM < ATRASO_DEL_AVISO_MS - 100;
    const probadoM = servidaM && seVioM !== null && ejercidoM;
    anotar('M. al volver la red con el otro worker atrasado, la comanda que ya se veía no desaparece ni suena otra vez', probadoM && sinVerseM === 0 && sonoM === NOTAS, `${ejercidoM ? '' : 'no se ejerció el atraso: '}se vio a los ${seVioM} ms, la red volvió a los ${volvioM} ms, ${sinVerseM} miradas sin verla, ${sonoM} tonos`);
    await atrasada.detener();
    const ejercidoL = tardanzas.every((t) => t.ibaAtrasada && t.leTocaron > 0);
    const aTiempo = (t) => t.ver !== null && t.ver < 5000 && t.sonar !== null && t.sonar < 5000;
    anotar('L. con el otro worker atrasado, una comanda nueva se ve y suena en menos de 5 s', ejercidoL && tardanzas.every(aTiempo), `${ejercidoL ? '' : 'no se ejerció el atraso: '}[las dos lecturas | sólo comandas] ${JSON.stringify(tardanzas)}`);

    // O y P. Con la tercera ronda de esa misma mesa: la segunda se sirve antes.
    await servirLaDeM();
    await pideM.agregar(platillo);
    await lineaCallada(navegador, pagina, mesaM.numero, () => pideM.confirmar());

    // Q. Más atrasado que en L y M: la repetición tiene que caer antes de que se entere, también con la máquina cargada.
    const muyAtrasada = await arrancarAtrasada(servidor, { ms: ATRASO_DE_Q_MS, nombre: 'muy-atrasada' });
    const contextoQ = await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 820, height: 1180 } });
    await contextoQ.addInitScript(contarTonos);
    const entrarQ = (suya, origen) => entrarEnTableta(suya, origen, 'Tableta de la cava', 'Lupita');
    const tabletaQ = await abrirTabletaAtrasada({ contexto: contextoQ, servidor, atrasada: muyAtrasada, atrasoMs: ATRASO_DE_Q_MS, entrar: entrarQ });
    const { mesa: mesaQ, pide: pideQ } = pidieron[0];
    const llamo = await pideQ.http.pedir('POST', '/llamar-mesero');
    if (llamo.estado !== 201) throw new Error(`llamar al mesero: HTTP ${llamo.estado}`);
    const vueltasQ = [];
    const porQue = [undefined, mesaQ.numero];
    for (const llamada of porQue) {
      await servirLaDeM();
      await pideM.agregar(platillo);
      vueltasQ.push(await tabletaQ.vivir({ numero: mesaM.numero, escribir: () => pideM.confirmar(), llamada }));
    }
    await tabletaQ.cerrar();
    await muyAtrasada.detener();
    // Sin haberla visto desaparecer y volver, que suene una vez no prueba nada; y la acción tuvo que perderse de verdad.
    const ejercidoQ = vueltasQ.every((v, i) => v.ibaAtrasada && v.volvio !== undefined && (v.cortes > 0) === (porQue[i] !== undefined));
    if (process.env.VERBOSO) console.log(`  ${JSON.stringify(vueltasQ)}`);
    anotar('Q. con la línea en el worker atrasado, una comanda que desaparece un momento y vuelve suena una sola vez, y la siguiente también suena', ejercidoQ && vueltasQ.every((v) => v.tonos === NOTAS), `${ejercidoQ ? '' : 'no se ejerció la desaparición: '}[vuelve la red | una acción que se perdió] ${JSON.stringify(vueltasQ)}`);

    // I. «Usar este teléfono»: el dueño, desde su panel, en el teléfono que tiene en la mano.
    const rid = servidor.sql(`select id from restaurante where slug = '${SLUG}'`);
    const pedirEnlace = async () => {
      const r = await servidor.admin('POST', `/restaurantes/${rid}/aparatos/pase`);
      if (r.estado !== 201) throw new Error(`El dueño no pudo pedir el enlace (HTTP ${r.estado}).`);
      const dado = new URL(r.datos.enlace);
      const delEnlace = secreto(dado.hash.replace('#pase=', ''), 'enlace');
      // En Chromium `DOMINIO` va sin puerto, así que el origen se cambia por el de este servidor; lo demás es el que dio.
      return { url: `${ORIGEN}${dado.pathname}${dado.search}${dado.hash}`, secreto: delEnlace, bienArmado: dado.hostname === 'localhost' && dado.pathname === `/staff/${SLUG}` && dado.hash === `#pase=${delEnlace}` };
    };
    const enLaBase = () => servidor.sql(`select (select count(*) from aparato_personal where activo) || ' ' || (select count(*) from pase_aparato where usado_en is not null)`);
    const mano = await (await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 } })).newPage();
    mano.setDefaultTimeout(15_000);
    const pedidas = [];
    mano.on('request', (q) => pedidas.push(`${q.url().split('#')[0]} ${q.headers().referer ?? ''}`));
    /**
     * Como el botón: en la misma pestaña, desde la dirección del panel y con el panel ya pintado. Al cargar, el panel
     * lleva a su acceso (`replaceState`, unos milisegundos después de `load`), y en WebKit eso deja sin efecto una
     * navegación que ya había salido; nadie puede tocar un botón antes de que exista.
     */
    const abrirDesdeElPanel = async (enlace) => {
      await mano.goto(`${servidor.origenPanel}/admin`);
      await mano.waitForURL('**/admin/acceso');
      await mano.getByRole('heading').first().waitFor();
      await Promise.all([mano.waitForURL(`${ORIGEN}/staff/**`), mano.evaluate((u) => window.location.assign(u), enlace.url)]);
    };
    const preguntaDelEnlace = mano.getByRole('heading', { name: '¿Usar este teléfono en La Ceiba?' });
    const losNombres = mano.getByRole('heading', { name: '¿Quién eres?' });
    /** Lo que el navegador enseña o guarda de esta página, junto. */
    const loQueQueda = () =>
      mano.evaluate(async () => {
        const claves = [];
        for (const nombre of await caches.keys()) for (const q of await (await caches.open(nombre)).keys()) claves.push(q.url);
        return JSON.stringify([location.href, document.title, document.documentElement.outerHTML, history.state, { ...localStorage }, { ...sessionStorage }, claves]);
      });

    const enlace = await pedirEnlace();
    const alPedirlo = enLaBase();
    await abrirDesdeElPanel(enlace);
    await preguntaDelEnlace.waitFor();
    const barraLimpia = mano.url() === `${ORIGEN}/staff/${SLUG}`;
    const alPreguntar = await loQueQueda();
    await espera(1000);
    const abrirNoCambia = enLaBase() === alPedirlo;
    await mano.getByRole('button', { name: 'No', exact: true }).click();
    await mano.getByRole('img', { name: /^Código QR de / }).waitFor();
    const noDejaTodo = enLaBase() === alPedirlo;

    const codigosPedidos = () => servidor.sql('select count(*) from codigo_aparato');
    const codigosAntes = codigosPedidos();
    await abrirDesdeElPanel(enlace);
    await preguntaDelEnlace.waitFor();
    // Los primeros 600 ms no responde (`aria-disabled`): Playwright espera a que lo haga, como una persona.
    await mano.getByRole('button', { name: 'Sí, usarlo' }).click();
    await losNombres.waitFor();
    const [activosAntes, usadosAntes] = alPedirlo.split(' ').map(Number);
    const autorizado = enLaBase() === `${activosAntes + 1} ${usadosAntes + 1}` && codigosPedidos() === codigosAntes;
    const alAutorizar = await loQueQueda();
    await mano.getByRole('button', { name: 'Entrar como Marisol' }).click();
    for (const d of PIN) await mano.getByRole('button', { name: d, exact: true }).click();
    await mano.getByRole('button', { name: 'Entrar', exact: true }).click();
    const conPin = await mano.getByRole('heading', { name: 'Mesas' }).waitFor().then(() => true, () => false);

    // El mismo enlace, ya gastado, en otro teléfono: el código de siempre, sin nombres.
    const ajeno = await (await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 } })).newPage();
    await ajeno.goto(enlace.url);
    const yaNoSirve = await ajeno.getByText('Ese enlace ya no sirve.').waitFor({ timeout: 8000 }).then(() => true, () => false);
    const ajenoSinNombres = (await ajeno.getByRole('heading', { name: '¿Quién eres?' }).count()) === 0 && !ajeno.url().includes('#');

    // Uno nuevo en el teléfono que ya sirve aquí: derecho a los nombres, sin preguntar ni gastarlo.
    const otroEnlace = await pedirEnlace();
    const antesDelOtro = enLaBase();
    await abrirDesdeElPanel(otroEnlace);
    await losNombres.waitFor();
    const derecho = (await preguntaDelEnlace.count()) === 0 && enLaBase() === antesDelOtro;

    const sinSecreto = ![alPreguntar, alAutorizar, await loQueQueda(), ...pedidas].some((t) => t.includes(enlace.secreto) || t.includes(otroEnlace.secreto));
    const enClaro = servidor.sql(`select count(*) from pase_aparato p where position('${enlace.secreto}' in p::text) > 0`);
    const guardados = servidor.sql('select count(*) from pase_aparato');
    const pasosI = { bienArmado: enlace.bienArmado, barraLimpia, abrirNoCambia, noDejaTodo, autorizado, conPin, yaNoSirve, ajenoSinNombres, derecho, sinSecreto, soloSuHash: enClaro === '0' && guardados === '2' };
    const falloI = Object.keys(pasosI).filter((k) => !pasosI[k]);
    anotar('I. «Usar este teléfono»: abrir el enlace sólo pregunta, «Sí» autoriza sin código, sirve una vez y el secreto no queda en ningún lado', falloI.length === 0, `falló: ${falloI.join(', ')}`);

    // K. El aviso se pinta arriba de «Mi mesa» y «Confirmar» queda abajo. Va al final: deja un platillo agotado.
    const mesaK = servidor.mesas()[5];
    const suyo = await (await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 } })).newPage();
    suyo.setDefaultTimeout(15_000);
    const vio = vigilarTelefono(suyo); // si K falla, qué vio este teléfono (T-4.74)
    alFallar = () => vio.contar();
    vio.hito('goto /m/<codigo>');
    await suyo.goto(`${ORIGEN}/m/${mesaK.codigo}`);
    await unirseEnPantalla(suyo, (await salon.darEntrada(mesaK.numero)).cifras);
    const cuatro = disponibles.slice(-4);
    for (const p of cuatro) {
      const estado = await suyo.evaluate(
        async (id) => (await fetch('/api/v1/p/orden/items', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ platillo_id: id, cantidad: 1 }) })).status,
        p.id,
      );
      if (estado !== 201) throw new Error(`agregar un platillo: HTTP ${estado}`);
    }
    vio.hito('goto /m/<codigo>/menu');
    await suyo.goto(`${ORIGEN}/m/${mesaK.codigo}/menu`);
    vio.hito('toque en «Mi orden»');
    const suOrden = await abrirMiMesa(suyo);
    await suOrden.getByRole('button', { name: /^Confirmar mi orden/ }).waitFor();
    const agotado = await salon.http.pedir('POST', `/platillos/${cuatro[3].id}/disponible`, { disponible: false });
    if (agotado.estado !== 200) throw new Error(`marcar agotado: HTTP ${agotado.estado}`);
    vio.hito('toque en «Confirmar mi orden»');
    await confirmarMiOrden(suOrden);
    const suAviso = suOrden.getByRole('alert');
    await suAviso.filter({ hasText: cuatro[3].nombre }).waitFor();
    await espera(300); // el desplazamiento
    const lugar = await suAviso.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const encima = [r.top + 4, r.top + r.height / 2, r.bottom - 4].map((y) => el.contains(document.elementFromPoint(r.left + r.width / 2, y)));
      return { arriba: Math.round(r.top), abajo: Math.round(r.bottom), ventana: window.innerHeight, despejado: encima.every(Boolean) };
    });
    anotar('K. con cuatro platillos y uno agotado, el aviso de confirmar queda dentro de la ventana y sin nada encima', lugar.arriba >= 0 && lugar.abajo <= lugar.ventana && lugar.despejado, JSON.stringify(lugar));
    if (!resultados.at(-1)) await alFallar();
    alFallar = null;

    // N. Con ratón, el clic no llega si lo que se apretó se recrea antes de soltar: la barra cambia de número con el botón apretado.
    {
      await volverAlMenu(suyo);
      const barra = suyo.getByRole('button', { name: BARRA });
      await suOrden.waitFor({ state: 'hidden' });
      const antes = await barra.innerText();
      const caja = await barra.boundingBox();
      await suyo.mouse.move(caja.x + caja.width / 2, caja.y + caja.height / 2);
      await suyo.mouse.down();
      await suyo.evaluate(
        (id) => fetch('/api/v1/p/orden/items', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ platillo_id: id, cantidad: 1 }) }),
        cuatro[0].id,
      );
      const cambio = await esperarA(async () => (await barra.innerText()) !== antes);
      await suyo.mouse.up();
      const abrio = await suOrden.waitFor({ timeout: 5000 }).then(() => true, () => false);
      anotar('N. un clic en «Mi orden» que coincide con un cambio de su número abre «Mi mesa» igual', Boolean(cambio) && abrio, `cambió: ${Boolean(cambio)}, abrió: ${abrio}`);
    }

    // R. La nota escrita y sin salir del campo sale con la orden. La mesa de A quedó libre; una persona, así la ronda sale.
    {
      const tactil = await (await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })).newPage();
      tactil.setDefaultTimeout(15_000);
      await tactil.goto(`${ORIGEN}/m/${mesaA.codigo}`);
      await unirseEnPantalla(tactil, (await salon.darEntrada(nA)).cifras);
      const puesto = await tactil.evaluate(
        async (id) => (await fetch('/api/v1/p/orden/items', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ platillo_id: id, cantidad: 1 }) })).status,
        platillo,
      );
      if (puesto !== 201) throw new Error(`agregar un platillo: HTTP ${puesto}`);
      await tactil.goto(`${ORIGEN}/m/${mesaA.codigo}/menu`);
      await tactil.getByRole('button', { name: BARRA }).tap();
      const hoja = await paginaAbierta(tactil, MI_MESA);
      await abrirCantidadYNota(hoja);
      const campo = hoja.getByLabel('Nota para la cocina');
      const nota = 'sin cebolla, por favor';
      await campo.tap();
      await campo.fill(nota);
      const confirmar = hoja.getByRole('button', { name: /^Confirmar mi orden/ });
      // El caso más duro: sin `blur` que guarde nada antes del toque (puede fallar o seguir en camino). Se cancela el
      // `mousedown` para que el foco se quede en el campo, y se apunta dónde estaba al tocar.
      await confirmar.evaluate((boton) => {
        boton.addEventListener('mousedown', (e) => e.preventDefault(), true);
        boton.addEventListener('click', () => { window.__focoEnElCampo = document.activeElement?.tagName === 'INPUT'; }, true);
      });
      await confirmar.tap();
      // Es la única persona de la mesa: al confirmar sale la ronda. Lo que se comprueba se lee en la tableta.
      const sinSalir = await tactil.evaluate(() => window.__focoEnElCampo === true);
      await alPiso();
      await tarjeta(nA).click();
      await pagina.getByLabel('Comanda 1').waitFor({ timeout: 8000 });
      const llego = await pagina.getByLabel('Comanda 1').getByText(nota).waitFor({ timeout: 8000 }).then(() => true, () => false);
      anotar('R. escribir la nota y tocar «Confirmar mi orden» sin salir del campo: el personal la lee en la comanda', sinSalir && llego, `sin salir del campo: ${sinSalir}; en la comanda: ${llego}`);
    }

    // S y T. La franja y el pedido primero, en el tamaño de un teléfono.
    {
      // Nada pendiente de los pasos de antes: la franja nombra lo más viejo.
      const pendientes = (await salon.http.pedir('GET', '/comandas')).datos;
      for (const c of pendientes.comandas.filter((x) => x.estado === 'abierta')) await salon.http.pedir('POST', `/comandas/${c.id}/atender`);
      for (const l of pendientes.llamadas) await salon.http.pedir('POST', `/llamadas/${l.id}/atender`);
      await pagina.setViewportSize({ width: 390, height: 844 });
      const [mesaS, mesaT] = [servidor.mesas()[5], mesaB];
      // Las ocho mesas ya se usaron: estas dos se cierran directo en la base para sentar gente nueva.
      servidor.sql(`update sesion_grupal s set estado = 'cerrada', fin = now() from mesa m where m.id = s.mesa_id and m.numero in (${mesaS.numero}, ${mesaT.numero}) and s.estado <> 'cerrada'`);
      const gente = [];
      for (let i = 0; i < 4; i++) gente.push(await sentar(mesaS));
      for (const g of gente) {
        for (const p of disponibles.slice(0, 3)) await g.agregar(p.id);
        await g.confirmar();
      }
      await alPiso();
      await tarjeta(mesaS.numero).click();
      const atender = pagina.getByRole('button', { name: 'Atender', exact: true });
      await atender.waitFor({ timeout: 8000 });
      /** Entero dentro de la ventana y sin nada encima. */
      const aLaVista = (boton) =>
        boton.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return r.top >= 0 && r.bottom <= window.innerHeight && el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        });
      await espera(400); // la entrada de la pantalla
      const sinBajar = await aLaVista(atender);
      const deDoce = await pagina.getByLabel('Comanda 1').getByRole('listitem').count();

      // Con la pantalla abajo, mirando a una persona, llama otra mesa.
      const otra = await sentar(mesaT);
      await pagina.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 2));
      await espera(300);
      const persona = pagina.locator('[data-miembro]').nth(1);
      await persona.scrollIntoViewIfNeeded();
      const antes = await persona.boundingBox();
      const llamada = await otra.http.pedir('POST', '/llamar-mesero');
      if (llamada.estado !== 201) throw new Error(`llamar al mesero: HTTP ${llamada.estado}`);
      const franja = pagina.locator('[data-franja] button');
      await franja.filter({ hasText: `La mesa ${mesaT.numero} llama` }).waitFor({ timeout: 8000 });
      await espera(500);
      const despues = await persona.boundingBox();
      const corrido = Math.round(Math.abs(despues.y - antes.y));
      const franjaArriba = await aLaVista(franja);
      await franjaQuieta(pagina, `La mesa ${mesaT.numero} llama`);
      const centroDe = async (b) => {
        const r = await b.boundingBox();
        return [r.x + r.width / 2, r.y + r.height / 2];
      };
      const toqueDeIda = await seguirElToque(pagina, await centroDe(franja));
      await franja.click();
      const ida = await toqueDeIda();
      const fue = await pagina.getByRole('heading', { name: `Mesa ${mesaT.numero}`, exact: true }).waitFor({ timeout: 6000 }).then(() => true, () => false);
      // Desde la otra mesa, la franja regresa al pedido que sigue sin atender.
      await franja.filter({ hasText: `La mesa ${mesaS.numero} mandó su pedido` }).waitFor({ timeout: 8000 });
      await franjaQuieta(pagina, `La mesa ${mesaS.numero} mandó su pedido`);
      const toqueDeVuelta = await seguirElToque(pagina, await centroDe(franja));
      await franja.click();
      const vuelta = await toqueDeVuelta();
      await pagina.getByRole('heading', { name: `Mesa ${mesaS.numero}`, exact: true }).waitFor({ timeout: 6000 }).catch((e) => {
        throw new Error(`S, el toque de vuelta a la mesa ${mesaS.numero}: ${vuelta} · ${e.message}`);
      });
      await atender.waitFor();
      await espera(400);
      const deVuelta = await aLaVista(atender);
      anotar(
        'S. un pedido de doce platillos va primero con «Atender» a la vista; la franja nombra la otra mesa sin mover lo que se ve, lleva a ella y regresa',
        sinBajar && deDoce === 12 && corrido <= 2 && franjaArriba && fue && deVuelta,
        `sin bajar ${sinBajar}, renglones ${deDoce}, corrido ${corrido} px, franja arriba ${franjaArriba}, fue ${fue}, de vuelta ${deVuelta}; toque de ida: ${ida}`,
      );

      // T. Con el pedido atendido y la mesa a la vista, entra otro mientras se va a tocar «Cerrar todas las cuentas».
      await espera(700);
      await atender.click();
      await pagina.getByRole('button', { name: 'Servida', exact: true }).waitFor({ timeout: 8000 });
      await pagina.evaluate(() => window.scrollTo(0, 0));
      const cerrar = pagina.getByRole('button', { name: 'Cerrar todas las cuentas' });
      await espera(700);
      const boton = await cerrar.boundingBox();
      // Desde la segunda ronda sólo se espera a quien pidió: cada uno manda la suya, y entran tres seguidas. Cada una se
      // pinta aparte: es el peor caso, porque Safari corta una fracción de píxel en cada desplazamiento y se van sumando.
      for (const [i, g] of gente.slice(0, 3).entries()) {
        await g.agregar(disponibles[0].id);
        await g.confirmar();
        await pagina.getByLabel(`Comanda ${i + 2}`, { exact: true }).waitFor({ timeout: 8000 });
      }
      await espera(500);
      const enSuSitio = Math.round(Math.abs((await cerrar.boundingBox()).y - boton.y));
      anotar('T. tres pedidos que entran seguidos no mueven el botón que se iba a tocar', enSuSitio <= 2, `se corrió ${enSuSitio} px`);

      // U. Una persona en la mesa y una tableta alta: la página cabe entera y lo que la franja empuja no se puede desplazar.
      await pagina.setViewportSize({ width: 390, height: 1400 });
      const [mesaU, mesaV] = [servidor.mesas()[6], servidor.mesas()[4]];
      const limpiar = async () => {
        const piso = (await salon.http.pedir('GET', '/comandas')).datos;
        for (const c of piso.comandas.filter((x) => x.estado === 'abierta')) await salon.http.pedir('POST', `/comandas/${c.id}/atender`);
        for (const l of piso.llamadas) await salon.http.pedir('POST', `/llamadas/${l.id}/atender`);
      };
      await limpiar();
      servidor.sql(`update sesion_grupal s set estado = 'cerrada', fin = now() from mesa m where m.id = s.mesa_id and m.numero in (${mesaU.numero}, ${mesaV.numero}) and s.estado <> 'cerrada'`);
      const sola = await sentar(mesaU);
      const lejos = await sentar(mesaV);
      await alPiso();
      await tarjeta(mesaU.numero).click();
      const liberar = pagina.getByRole('button', { name: 'Liberar la mesa' });
      await liberar.waitFor({ timeout: 8000 });
      await espera(1000);
      /** Lo que hay para desplazar: con menos que el alto de la franja, lo que ella empuja no se repone. */
      const sobra = await pagina.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
      const cabe = sobra < 40;
      const centro = async (b) => {
        const r = await b.boundingBox();
        return [r.x + r.width / 2, r.y + r.height / 2];
      };
      /** Toca donde estaba el botón y dice qué hay ahora ahí y si algo se abrió. */
      const tocarDondeEstaba = async ([x, y]) => {
        const ahi = await pagina.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest('button')?.textContent ?? '', [x, y]);
        await pagina.mouse.click(x, y);
        await espera(400);
        return { ahi, abrio: await pagina.getByRole('dialog').count() };
      };
      const antesDeLaFranja = await centro(liberar);
      const llamo = await lejos.http.pedir('POST', '/llamar-mesero');
      if (llamo.estado !== 201) throw new Error(`llamar al mesero: HTTP ${llamo.estado}`);
      await franja.waitFor({ timeout: 8000 });
      const alAparecer = await tocarDondeEstaba(antesDeLaFranja);
      await espera(700);
      const antesDeIrse = await centro(liberar);
      await limpiar();
      await franja.waitFor({ state: 'detached', timeout: 8000 });
      const alIrse = await tocarDondeEstaba(antesDeIrse);
      await espera(700);
      await liberar.click();
      const responde = await pagina.getByRole('dialog').waitFor({ timeout: 4000 }).then(() => true, () => false);
      await pagina.keyboard.press('Escape');
      anotar(
        'U. en una mesa que cabe entera, la franja que aparece o se va no deja que el toque caiga en otro botón',
        cabe && alAparecer.ahi !== 'Liberar la mesa' && alAparecer.abrio === 0 && alIrse.ahi !== 'Liberar la mesa' && alIrse.abrio === 0 && responde,
        `sobran ${sobra} px; al aparecer había «${alAparecer.ahi}», abrió ${alAparecer.abrio}; al irse había «${alIrse.ahi}», abrió ${alIrse.abrio}; después responde ${responde}`,
      );

      /**
       * El primer toque de un doble toque en `punto`, y qué botón hay ahí cuando va a caer el segundo: 250 ms después o, si la
       * máquina va lenta, en cuanto lo que se tocó se quita. Lo que queda ahí ignora el toque 600 ms desde ese momento, no
       * desde el primero: con un tope de 500 ms, en la CI de WebKit la franja a veces no se había ido y W salía en rojo.
       */
      const tocarYVerQueQueda = async (punto) => {
        const tocado = await pagina.evaluateHandle(([px, py]) => document.elementFromPoint(px, py)?.closest('button') ?? null, punto);
        await pagina.mouse.click(...punto);
        await espera(250);
        return pagina.evaluate(async ([antes, [px, py]]) => {
          const hasta = performance.now() + 5000;
          for (;;) {
            const boton = document.elementFromPoint(px, py)?.closest('button') ?? null;
            if ((boton && boton !== antes && boton.textContent === 'Atender') || performance.now() > hasta) return boton === antes ? 'lo mismo que se tocó' : (boton?.textContent ?? '');
            await new Promise((listo) => requestAnimationFrame(listo));
          }
        }, [tocado, punto]);
      };

      // V. Dos rondas sin atender: el «Atender» fijo del segundo queda donde estaba el del primero.
      await pagina.setViewportSize({ width: 390, height: 844 });
      await pagina.evaluate(() => window.scrollTo(0, 0));
      for (let ronda = 0; ronda < 2; ronda++) {
        for (const p of disponibles.slice(0, 12)) await sola.agregar(p.id); // más altas que la pantalla
        await sola.confirmar();
      }
      await pagina.getByLabel('Comanda 2').waitFor({ timeout: 8000 });
      // Lo que llega se pinta arriba sin mover lo que se veía: se sube a leerlo.
      await pagina.evaluate(() => window.scrollTo(0, 0));
      await espera(1000);
      const primero = await centro(pagina.getByLabel('Comanda 1').getByRole('button', { name: 'Atender' }));
      const debajo = await tocarYVerQueQueda(primero);
      await pagina.mouse.click(...primero);
      await espera(1500);
      const sinAtender = (await salon.http.pedir('GET', '/comandas')).datos.comandas.filter((c) => c.estado === 'abierta').length;
      anotar('V. un doble toque en «Atender» no atiende el pedido que sube bajo el dedo', debajo === 'Atender' && sinAtender === 1, `debajo del segundo toque «${debajo}» en ${primero.map(Math.round)}, sin atender ${sinAtender}`);

      // W. Dos pedidos sin atender otra vez, el segundo fuera de la pantalla: la franja lo dice y el primer toque baja a él.
      const enQueEsta = (punto) => pagina.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest('button')?.textContent ?? '', punto);
      const sinAtenderAhora = async () => (await salon.http.pedir('GET', '/comandas')).datos.comandas.filter((c) => c.estado === 'abierta').length;
      await limpiar();
      for (let ronda = 0; ronda < 2; ronda++) {
        for (const p of disponibles.slice(0, 12)) await sola.agregar(p.id);
        await sola.confirmar();
      }
      await pagina.getByLabel('Comanda 4').waitFor({ timeout: 8000 });
      await pagina.evaluate(() => window.scrollTo(0, 0));
      await franjaQuieta(pagina, `La mesa ${mesaU.numero} mandó su pedido`);
      const enLaFranja = await centro(franja);
      // La franja dice lo mismo para los dos pedidos de la mesa: de cuál habla se ve en cuál queda fuera de lo que ella
      // cuenta como visto (64 px arriba, 24 abajo; `QueMesaLlama`).
      const dondeEstan = () =>
        pagina.evaluate(() => {
          const pedidos = [...document.querySelectorAll('[data-ancla^="comanda:"][data-ancla$=":pendiente"]')].map((el) => {
            const { top, bottom } = el.getBoundingClientRect();
            return `${el.getAttribute('aria-label')} de ${Math.round(top)} a ${Math.round(bottom)}${bottom < 64 || top > innerHeight - 24 ? ' (tapado)' : ''}`;
          });
          const franja = document.querySelector('[data-franja]')?.getBoundingClientRect();
          const donde = franja ? `en ${Math.round(franja.left)},${Math.round(franja.top)} de ${Math.round(franja.width)}×${Math.round(franja.height)}` : 'quitada';
          return `bajado ${Math.round(scrollY)} px de ${document.documentElement.scrollHeight}, ${pedidos.join(', ')}, ${document.querySelectorAll('[data-ancla^="comanda:"]').length} pedidos en la página, franja ${donde}`;
        });
      const antesDelToque = await dondeEstan();
      const toque = await seguirElToque(pagina, enLaFranja);
      const quedo = await tocarYVerQueQueda(enLaFranja);
      const trasElToque = `${await toque()} · ${await dondeEstan()}`;
      await pagina.mouse.click(...enLaFranja);
      await espera(1500);
      const siguen = await sinAtenderAhora();
      anotar('W. un doble toque en la franja no atiende el pedido que queda donde ella estaba', quedo === 'Atender' && siguen === 2, `debajo del segundo toque «${quedo}», sin atender ${siguen}; antes: ${antesDelToque}; tras el primer toque: ${trasElToque}`);

      // X. Otra persona atiende la llamada con la página bajada: la franja se va y no se corre nada.
      const mesaX = servidor.mesas()[3];
      await limpiar();
      servidor.sql(`update sesion_grupal s set estado = 'cerrada', fin = now() from mesa m where m.id = s.mesa_id and m.numero = ${mesaX.numero} and s.estado <> 'cerrada'`);
      const llamona = await sentar(mesaX);
      await alPiso();
      await tarjeta(mesaS.numero).click();
      const darEntrada = pagina.getByRole('button', { name: 'Dar entrada' });
      await darEntrada.waitFor({ timeout: 8000 });
      const llama = await llamona.http.pedir('POST', '/llamar-mesero');
      if (llama.estado !== 201) throw new Error(`llamar al mesero: HTTP ${llama.estado}`);
      await franja.waitFor({ timeout: 8000 });
      await espera(1000);
      // El punto de la franja que da sobre «Dar entrada», que queda justo debajo de ella.
      const tapa = [(await centro(darEntrada))[0], (await centro(franja))[1]];
      const bajada = await darEntrada.evaluate((el, y) => {
        const r = el.getBoundingClientRect();
        window.scrollTo(0, window.scrollY + r.top + r.height / 2 - y);
        return window.scrollY;
      }, tapa[1]);
      await espera(700);
      await limpiar();
      await franja.waitFor({ state: 'detached', timeout: 8000 });
      const bajo = await enQueEsta(tapa);
      await pagina.mouse.click(...tapa);
      await espera(1000);
      const abrio = await pagina.getByRole('dialog').count();
      await pagina.mouse.click(...tapa);
      const despuesSi = await pagina.getByRole('dialog').waitFor({ timeout: 4000 }).then(() => true, () => false);
      await pagina.keyboard.press('Escape');
      anotar(
        'X. con la página bajada, el toque que iba a la franja que se fue no cae en el botón que tapaba',
        bajada > 80 && bajo === 'Dar entrada' && abrio === 0 && despuesSi,
        `bajada ${Math.round(bajada)} px, debajo «${bajo}», abrió ${abrio}; después responde ${despuesSi}`,
      );

      // Y. Mover el nodo de una comanda le quita el foco: con teclado o lector, tiene que volver a su botón.
      await limpiar();
      await alPiso();
      await tarjeta(mesaU.numero).click();
      for (let ronda = 0; ronda < 2; ronda++) {
        for (const p of disponibles.slice(0, 2)) await sola.agregar(p.id);
        await sola.confirmar();
      }
      const primera = pagina.getByLabel('Comanda 5');
      await pagina.getByLabel('Comanda 6').waitFor({ timeout: 8000 });
      await primera.getByRole('button', { name: 'Atender' }).focus();
      await pagina.keyboard.press('Enter');
      await primera.getByRole('button', { name: 'Servida' }).waitFor({ timeout: 8000 });
      await espera(500);
      const conFoco = await primera.getByRole('button', { name: 'Servida' }).evaluate((el) => el === document.activeElement);
      const debajoDelOtro = await primera.evaluate((el) => el.getBoundingClientRect().top > document.querySelector('[aria-label="Comanda 6"]').getBoundingClientRect().top);
      anotar('Y. atender con el teclado deja el foco en «Servida», ya debajo del otro pedido', conFoco && debajoDelOtro, `con foco ${conFoco}, debajo ${debajoDelOtro}`);

      // Z. La sección sale de la dirección: el servidor tiene que dar la app también en la del turno.
      await pagina.setViewportSize({ width: 390, height: 844 });
      await alPiso();
      await tarjeta(mesaU.numero).click();
      const titulo = pagina.getByRole('heading', { name: `Mesa ${mesaU.numero}`, exact: true });
      await titulo.waitFor();
      const elAtender = pagina.getByLabel('Comanda 6').getByRole('button', { name: 'Atender' });
      await elAtender.waitFor();
      const caja = await elAtender.boundingBox();
      const cabeAtender = Boolean(caja) && caja.y >= 0 && caja.y + caja.height <= 844;
      const descripcion = await primera
        .getByRole('button', { name: 'Servida', exact: true })
        .evaluate((el) => document.getElementById(el.getAttribute('aria-describedby') ?? '')?.textContent ?? '');
      const enTurno = () => pagina.getByRole('heading', { name: 'Turno de hoy' }).waitFor({ timeout: 8000 }).then(() => true, () => false);
      await pagina.getByRole('button', { name: 'Turno', exact: true }).click();
      const llego = (await enTurno()) && new URL(pagina.url()).pathname === `/staff/${SLUG}/turno`;
      const recarga = await pagina.reload();
      const recargo = recarga?.status() === 200 && (await enTurno());
      await pagina.goBack();
      const volvio = await titulo.waitFor({ timeout: 8000 }).then(() => true, () => false);
      await pagina.getByRole('button', { name: '← Mesas' }).click();
      const enLista = () => pagina.getByRole('heading', { name: 'Mesas', exact: true }).waitFor({ timeout: 8000 }).then(() => true, () => false);
      const lista = await enLista();
      // Volver del turno es «atrás», que no llega al instante: dos toques seguidos no retroceden dos pasos, hasta la mesa.
      await pagina.getByRole('button', { name: 'Turno', exact: true }).click();
      await enTurno();
      await pagina.getByRole('button', { name: 'Mesas', exact: true }).evaluate((el) => {
        el.click();
        el.click();
      });
      await espera(700);
      const doble = (await enLista()) && new URL(pagina.url()).pathname === `/staff/${SLUG}`;
      anotar(
        'Z. «Atender» a la vista junto a un pedido en cocina que dice cuándo tocar «Servida»; «Turno», recargar, «atrás» y «← Mesas»',
        cabeAtender && descripcion === 'Tócalo cuando la lleves a la mesa.' && llego && recargo && volvio && lista && doble,
        `a la vista ${cabeAtender}, descripción «${descripcion}», turno ${llego}, recarga ${recarga?.status()} ${recargo}, atrás ${volvio}, lista ${lista}, doble toque ${doble}`,
      );

      // AA. El peor platillo: el nombre y «qué lleva» más largos del contrato, sin un espacio donde partirse.
      const LARGO = `A${'W'.repeat(199)}`; // con «A», la primera de la lista: la última es de tamaño normal
      const deLaCeiba = `restaurante_id = (select id from restaurante where slug = '${SLUG}')`;
      servidor.sql(`update platillo set nombre = '${LARGO}', que_lleva = '${'m'.repeat(300)}', alergenos = '["gluten", "huevo", "soya"]' where id = '${disponibles[0].id}'`);
      const enLaBase = () => servidor.sql(`select string_agg(id::text, ',' order by id) from platillo where ${deLaCeiba} and not disponible`);
      const agotadosAntes = enLaBase();
      const hoja = pagina.getByRole('dialog');
      const nombreDe = (n) => hoja.getByRole('button', { name: n, exact: true });
      const interruptorDe = (n) => hoja.getByRole('switch', { name: `${n}: agotado`, exact: true });
      const COCINA = 'Si es por una alergia, pregunta en la cocina antes de contestar.';
      const malAA = [];
      let peticiones = 0;
      let noCabian = 0; // fichas que se abrieron al borde de abajo y hubo que traer a la vista
      let bajoElDedo = 0; // cuántas veces quedó un interruptor donde cae el segundo toque: sin eso no se probó nada
      const contar = (r) => (peticiones += /\/op\/platillos/.test(r.url()) ? 1 : 0);
      pagina.on('request', contar);
      const lugares = async (n) => {
        const [a, b] = [await nombreDe(n).boundingBox(), await interruptorDe(n).boundingBox()];
        return [a.y, a.height, b.x, b.y, b.width, b.height];
      };
      /** La fila (su lugar y el de su interruptor) y la caja que desplaza, para saber si la ficha cabía y si se lee entera. */
      const medirFila = (n) =>
        interruptorDe(n).evaluate((b) => {
          const caja = document.querySelector('[role=dialog] header').nextElementSibling;
          const [f, i, c] = [b.closest('[data-platillo]'), b, caja].map((e) => e.getBoundingClientRect());
          return { arriba: f.top, abajo: f.bottom, interruptor: i.top, techo: c.top, suelo: Math.min(c.bottom, c.top + caja.clientHeight), ventana: scrollY };
        });
      /** `null` si está bien: con sitio nada se corre; sin él, la fila sube lo justo y se ve entera (o llena la caja, si no cabe ni sola). */
      const comoQuedo = (antes, despues) => {
        const cabia = antes.abajo + (despues.abajo - despues.arriba) - (antes.abajo - antes.arriba) <= antes.suelo + 1;
        const corrido = Math.abs(despues.interruptor - antes.interruptor);
        if (!cabia) noCabian += 1;
        const entera = despues.abajo <= despues.suelo + 1 && despues.arriba >= despues.techo - 1;
        const llenaLaCaja = despues.abajo - despues.arriba > despues.suelo - despues.techo && despues.arriba <= despues.techo + 1;
        const bien = despues.ventana === antes.ventana && (cabia ? corrido <= 1 : entera || llenaLaCaja);
        return bien ? null : `cabía ${cabia}, se corrió ${corrido} px, entera ${entera}, ventana ${antes.ventana} → ${despues.ventana}`;
      };
      for (const [ancho, alto, letra] of [[390, 844, 100], [360, 740, 100], [320, 568, 100], [320, 568, 200]]) {
        const donde = `${ancho} px al ${letra} %`;
        await pagina.setViewportSize({ width: ancho, height: alto });
        await pagina.goto(`${ORIGEN}/staff/${SLUG}`);
        await pagina.getByRole('button', { name: 'Agotado', exact: true }).waitFor();
        await pagina.evaluate((pct) => document.documentElement.style.setProperty('font-size', `${pct}%`, 'important'), letra);
        await pagina.getByRole('button', { name: 'Agotado', exact: true }).click();
        for (const [busca, n, contiene] of [
          ['', LARGO, 'Contiene: '],
          ['Mole negro', 'Mole negro de Oaxaca', 'Contiene: '],
          ['Agua del día', 'Agua del día', 'El restaurante no dijo qué alérgenos lleva.'],
        ]) {
          await hoja.getByLabel('Buscar platillo').fill(busca);
          const cuantos = busca ? 1 : disponibles.length;
          await pagina.waitForFunction((c) => (c === 1 ? document.querySelectorAll('[role=dialog] [role=switch]').length === 1 : document.querySelectorAll('[role=dialog] [role=switch]').length >= c), cuantos);
          await nombreDe(n).scrollIntoViewIfNeeded();
          await espera(700);
          const antesDeAbrir = await lugares(n);
          /** Todo su lugar, no sólo lo que mida el botón; y la flecha se pinta encima: tampoco ahí se pierde el toque. El nombre enorme no cabe en la ventana. */
          const tapado = await nombreDe(n).evaluate((b) => {
            const r = b.parentElement.getBoundingClientRect();
            const puntos = [];
            if (r.height < 200) for (let y = r.top + 2; y < r.bottom - 1; y += 3) for (let x = r.left + 2; x < r.right - 1; x += 3) puntos.push([x, y]);
            return puntos.filter(([x, y]) => document.elementFromPoint(x, y) !== b).length;
          });
          const pedidas = peticiones;
          const filaAntes = await medirFila(n);
          // Los dos toques, seguidos: con una espera en medio, una máquina ocupada pasa de los 600 ms y el segundo ya vale.
          await pagina.mouse.dblclick(...(await centro(nombreDe(n))));
          await espera(200);
          const lugar = comoQuedo(filaAntes, await medirFila(n));
          const dice = await interruptorDe(n).evaluate((b) => [...b.parentElement.querySelectorAll('[aria-live] p')].map((x) => x.textContent));
          const seSale = await hoja.evaluate((h) => [...h.querySelectorAll('header ~ *, header ~ * *')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline' && e.clientWidth > 1).map((e) => `${e.tagName}.${e.className}`));
          const tactil = antesDeAbrir[1] >= 44 && antesDeAbrir[5] >= 44;
          if (lugar || !dice[0]?.startsWith(contiene) || dice.at(-1) !== COCINA || seSale.length || !tactil || tapado || peticiones !== pedidas)
            malAA.push(`${donde}, «${n.slice(0, 12)}»: ${lugar ?? 'en su sitio'}, dice ${JSON.stringify(dice).slice(0, 160)}, se salen ${seSale}, táctil ${tactil}, puntos tapados ${tapado}, peticiones ${peticiones - pedidas}`);
        }
        // Con la hoja hasta el final, cerrar la última ficha baja la lista: el segundo toque da en otra fila. Con la letra al
        // 200 % el nombre ya no se ve desde el final: no hay qué tocar.
        if (letra !== 100) continue;
        await hoja.getByLabel('Buscar platillo').fill('');
        await pagina.waitForFunction(() => document.querySelectorAll('[role=dialog] [role=switch]').length > 1);
        await espera(700);
        // Una fila pegada al borde de abajo: su ficha no cabe, y cortada parecería completa sin la frase de la cocina.
        const alBorde = await hoja.evaluate((h) => {
          const nombre = h.querySelectorAll('button[aria-expanded=false]')[5];
          nombre.closest('[data-platillo]').scrollIntoView({ block: 'end' });
          return nombre.getAttribute('aria-label');
        });
        await espera(100);
        const antesDelBorde = await medirFila(alBorde);
        const sinCaber = noCabian;
        await pagina.mouse.dblclick(...(await centro(nombreDe(alBorde))));
        await espera(200);
        const enElBorde = comoQuedo(antesDelBorde, await medirFila(alBorde));
        const abierta = await nombreDe(alBorde).getAttribute('aria-expanded');
        if (enElBorde || noCabian === sinCaber || abierta !== 'true') malAA.push(`${donde}, al borde «${alBorde}»: ${enElBorde ?? 'en su sitio'}, no cabía ${noCabian > sinCaber}, abierta ${abierta}`);
        await espera(700);
        const ultimo = hoja.locator('button[aria-expanded]').last();
        await ultimo.click();
        await espera(700);
        await hoja.getByRole('switch').last().evaluate((b) => b.parentElement.scrollIntoView({ block: 'end' }));
        await espera(100);
        const elUltimo = await centro(ultimo);
        const suInterruptor = [(await centro(hoja.getByRole('switch').last()))[0], elUltimo[1]];
        // Los dos sin nada en medio: cada viaje de más acerca los 600 ms, y pasados el segundo ya vale. Qué había, se mira después.
        await pagina.mouse.click(...elUltimo);
        await pagina.mouse.click(...suInterruptor);
        const llego = await pagina.evaluate(([x, y]) => document.elementFromPoint(x, y)?.getAttribute('aria-label') ?? '', suInterruptor);
        if (llego.endsWith(': agotado')) bajoElDedo += 1;
        await espera(400);
        if ((await ultimo.getAttribute('aria-expanded')) !== 'false') malAA.push(`${donde}: la última ficha no se cerró`);
      }
      pagina.off('request', contar);
      // Con el teclado abierto (de mentira, y se queda abierto al tocar un botón, como en un iPhone) una búsqueda corta no
      // se desplaza al vacío: hasta abajo se siguen viendo el campo y la fila. Y abrir la ficha no corre su interruptor.
      for (const [ancho, alto, tapa] of [[390, 844, 336], [375, 667, 260], [667, 375, 200]]) {
        const donde = `${ancho}×${alto} con teclado`;
        await pagina.setViewportSize({ width: ancho, height: alto });
        await pagina.goto(`${ORIGEN}/staff/${SLUG}`);
        await pagina.getByRole('button', { name: 'Agotado', exact: true }).waitFor();
        await pagina.evaluate((px) => {
          const vista = Object.assign(new EventTarget(), { height: innerHeight - px, offsetTop: 0, scale: 1 });
          Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => vista });
        }, tapa);
        await pagina.getByRole('button', { name: 'Agotado', exact: true }).click();
        await hoja.getByLabel('Buscar platillo').click();
        await hoja.getByLabel('Buscar platillo').fill('Agua del día');
        await pagina.waitForFunction(() => document.querySelector('[data-teclado]') && document.querySelectorAll('[role=dialog] [role=switch]').length === 1);
        await espera(700);
        const vacio = await hoja.evaluate((h) => {
          const caja = document.querySelector('[data-teclado=bajo]') ? h : h.querySelector('header').nextElementSibling;
          const estaba = caja.scrollTop;
          caja.scrollTop = 1e6;
          const techo = Math.max(0, caja.getBoundingClientRect().top);
          const campo = h.querySelector('input').getBoundingClientRect();
          const mide = { sobra: caja.scrollHeight - caja.clientHeight, campoSeVe: campo.top >= techo - 1 };
          caja.scrollTop = estaba;
          return mide;
        });
        const bajo = (await pagina.locator('[data-teclado=bajo]').count()) === 1;
        if (bajo) await interruptorDe('Agua del día').evaluate((b) => b.closest('[data-platillo]').scrollIntoView({ block: 'nearest' }));
        const antes = await medirFila('Agua del día');
        await pagina.mouse.dblclick(...(await centro(nombreDe('Agua del día'))));
        await espera(200);
        const despues = await medirFila('Agua del día');
        const corrido = Math.abs(despues.interruptor - antes.interruptor);
        if (process.env.VERBOSO) console.log(donde, bajo, vacio, antes, despues);
        // Con muy poco a la vista se desplaza la hoja entera y la ficha casi nunca cabe: ahí basta con que se lea.
        const seLee = despues.abajo <= alto - tapa + 1;
        if ((!bajo && !vacio.campoSeVe) || !seLee || despues.ventana !== antes.ventana || (!bajo && comoQuedo(antes, despues)))
          malAA.push(`${donde}: el campo se ve hasta abajo ${vacio.campoSeVe} (sobran ${vacio.sobra} px), la ficha se lee ${seLee}, se corrió ${corrido} px`);
      }
      const agotadosDespues = enLaBase();
      // Y el interruptor sigue a un toque, con su ficha abierta o cerrada.
      await espera(700);
      const guardado = pagina.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/disponible'));
      await interruptorDe('Agua del día').click();
      await (await guardado).finished();
      const marco = enLaBase() !== agotadosDespues;
      anotar(
        'AA. «Agotado» dice los alérgenos y qué lleva al tocar el nombre, sin mover su interruptor, sin pedir nada y sin marcar nada por un doble toque',
        malAA.length === 0 && bajoElDedo === 3 && noCabian >= 3 && agotadosDespues === agotadosAntes && marco,
        `${malAA.join(' · ') || 'todo en su sitio'}; interruptores bajo el segundo toque: ${bajoElDedo}; fichas que no cabían: ${noCabian}; marcados sin querer: ${agotadosDespues !== agotadosAntes}; el interruptor marca: ${marco}`,
      );
      await pagina.setViewportSize({ width: 820, height: 1180 });
    }

    await avisoDelPersonal(navegador);
    await tarjetaQueLlegaTarde(pagina);

    if (WEBKIT) saltar('AD. avisos en un aparato del personal', 'el WebKit de Playwright no tiene push, ni deja tocar una notificación, ni dice qué manifiesto tiene (`Page.getAppManifest` es de Chromium); en un iPhone de verdad lo dicen la Spec 007 §6-C y el simulador de T-4.139.');
    else await avisosEnElAparato(mesaA);

    await pedidosJuntos(navegador, salon, platillo);
  } catch (error) {
    await alFallar?.();
    if (process.env.VERBOSO) console.log(limpio(await pagina.locator('body').innerText().catch(() => '')).slice(0, 1500));
    anotar('guion interrumpido', false, limpio(error.message).split('\n').slice(0, 4).join(' '));
  } finally {
    await navegador.close();
  }
}

// La cuenta va fuera de `main`: un `return` temprano dentro no se la salta.
try {
  await main();
} catch (e) {
  console.error(limpio(e.message));
  process.exitCode = 1;
} finally {
  await servidor?.detener();
}
const fallos = resultados.filter((r) => !r).length;
console.log(`${resultados.length - fallos} de ${resultados.length} pasos ok`);
const completos = resumirMotor(resultados.length, PASOS);
process.exit(fallos === 0 && completos && !process.exitCode ? 0 : 1);
