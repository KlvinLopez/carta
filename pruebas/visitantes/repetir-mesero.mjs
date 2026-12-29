#!/usr/bin/env node
/**
 * Lo que el mesero distraído hizo sospechar, repetido sin modelo (T-4.68, AC-46.8): cuánto hay que bajar hasta
 * «Atender» y qué se ve cuando llega un aviso con el detalle de una mesa abierto. Imprime lo que mide y, si se le da un
 * archivo, lo deja para el informe.
 *
 *   NODE_PATH="$(npm root -g)" node pruebas/visitantes/repetir-mesero.mjs [docs/research/<informe>/repeticion.json]
 *
 * «Sonó» es que la aplicación creó un oscilador; «lo visible», el texto de los nodos que caen dentro de la ventana.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

import { abrirNavegador, ComensalHttp, decir, esperar, PersonalDeGuion, PIN_DESARROLLO, prepararServidor, RAIZ, secreto } from '../../frontend/scripts/comun.mjs';

import { autorizarAparato, consultas, OPCIONES_LOCALES, pedirLoSuyo, PLATILLOS_POR_PERSONA } from './mundo.mjs';
import { ALTO, ANCHO } from './telefono.mjs';

const ABIERTA = 2;
/** Mesa → cuántos comensales, para medir la altura. La abierta es la de los avisos. */
const MESAS_MEDIDAS = [
  [6, 1],
  [ABIERTA, 2],
  [4, 4],
];
const OTRA_QUE_PIDE = 7;
const SEGUNDOS_TRAS_EL_AVISO = 4;

const OIR = () => {
  const proto = window.BaseAudioContext?.prototype;
  if (!proto) return;
  const crear = proto.createOscillator;
  proto.createOscillator = function (...a) {
    window.__osciladores = (window.__osciladores ?? 0) + 1;
    return crear.apply(this, a);
  };
};

/** El texto que cae dentro de la ventana. Lo que es sólo para el lector de pantalla (una caja de 1 px) no cuenta. */
const visible = () => {
  const dentro = (r) => r.width > 1 && r.height > 1 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  const textos = [];
  const nodos = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let nodo = nodos.nextNode(); nodo; nodo = nodos.nextNode()) {
    const padre = nodo.parentElement;
    const texto = nodo.textContent.trim();
    if (!texto || !padre || getComputedStyle(padre).visibility === 'hidden') continue;
    const caja = padre.getBoundingClientRect();
    if (caja.width <= 1 || caja.height <= 1) continue;
    const rango = document.createRange();
    rango.selectNodeContents(nodo);
    if ([...rango.getClientRects()].some(dentro)) textos.push(texto);
  }
  return textos;
};

const servidor = await prepararServidor();
const navegador = await abrirNavegador(OPCIONES_LOCALES());
try {
  secreto(PIN_DESARROLLO, 'pin');
  const contexto = await navegador.newContext({ viewport: { width: ANCHO, height: ALTO }, deviceScaleFactor: 1, hasTouch: true, isMobile: true, locale: 'es-MX', timezoneId: 'America/Mexico_City' });
  await contexto.addInitScript(OIR);
  const pagina = await contexto.newPage();
  const boton = (nombre, donde = pagina) => donde.getByRole('button', typeof nombre === 'string' ? { name: nombre, exact: true } : { name: nombre });
  const quieta = async () => {
    await esperar(500);
    await pagina.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity));
  };

  await autorizarAparato(servidor, pagina, 'Teléfono de Lupita');
  await boton('Entrar como Lupita').tap();
  for (const digito of PIN_DESARROLLO) await boton(digito).tap();
  await boton('Entrar').tap();

  const mesero = await PersonalDeGuion.entrar(servidor, { persona: 'Chema', aparato: 'El que da las entradas' });
  const platillos = consultas(servidor).platillos();
  const codigo = (numero) => servidor.mesas().find((m) => m.numero === numero).codigo;
  const sentar = async (numero, cuantos) => {
    const comensales = [];
    for (let i = 0; i < cuantos; i += 1) comensales.push(await ComensalHttp.sentar(servidor, mesero, { numero, codigo: codigo(numero) }));
    return comensales;
  };
  const pedir = async (comensales) => {
    for (const [i, comensal] of comensales.entries()) await pedirLoSuyo(comensal, platillos, i);
  };
  const abrirMesa = async (numero) => {
    await boton(new RegExp(`^Mesa ${numero}, `)).tap();
    await pagina.locator(`section[aria-label="Mesa ${numero}"]`).waitFor();
  };

  // ── Cuánto hay que bajar ────────────────────────────────────────────────────────────────────────────────────
  const alturas = [];
  const sentados = new Map();
  for (const [numero, cuantos] of MESAS_MEDIDAS) {
    sentados.set(numero, await sentar(numero, cuantos));
    await pedir(sentados.get(numero));
    await abrirMesa(numero);
    const atender = boton('Atender', pagina.locator(`section[aria-label="Mesa ${numero}"] [aria-label="Comanda 1"]`));
    await atender.waitFor();
    await quieta();
    const caja = await atender.evaluate((e) => {
      const r = e.getBoundingClientRect();
      return { arriba: Math.round(r.top + window.scrollY), abajo: Math.round(r.bottom + window.scrollY) };
    });
    alturas.push({ comensales: cuantos, hastaAtender: caja.arriba, hastaElPieDelBoton: caja.abajo });
    decir(`${cuantos} comensal(es): «Atender» empieza a ${caja.arriba} px del inicio de la página y acaba a ${caja.abajo} px.`);
    await atender.tap();
    await boton('Servida', pagina.locator(`section[aria-label="Mesa ${numero}"]`)).waitFor();
    await boton('← Mesas').tap();
  }

  // ── Qué se ve cuando llega un aviso ─────────────────────────────────────────────────────────────────────────
  await abrirMesa(ABIERTA);
  const avisos = [];
  const llamar = async (comensal) => {
    const r = await comensal.http.pedir('POST', '/llamar-mesero');
    if (r.estado !== 201 && r.estado !== 200) throw new Error(`La llamada no salió: HTTP ${r.estado}.`);
  };
  async function probar(que, pantalla, alFinal, aviso) {
    await pagina.evaluate((abajo) => window.scrollTo(0, abajo ? document.body.scrollHeight : 0), alFinal);
    await quieta();
    const antes = await pagina.evaluate(visible);
    await pagina.evaluate(() => (window.__osciladores = 0));
    await aviso();
    await esperar(SEGUNDOS_TRAS_EL_AVISO * 1000);
    const despues = await pagina.evaluate(visible);
    const sono = (await pagina.evaluate(() => window.__osciladores)) > 0;
    const igual = JSON.stringify(antes) === JSON.stringify(despues);
    const cambio = igual ? '' : `salió «${antes.filter((t) => !despues.includes(t)).join(' / ')}», entró «${despues.filter((t) => !antes.includes(t)).join(' / ')}»`;
    avisos.push({ que, pantalla, sono, igual, cambio });
    decir(`${que}, pantalla ${pantalla}: ${sono ? 'suena' : 'NO suena'}; el texto visible ${igual ? 'es idéntico' : `cambió (${cambio})`}.`);
  }
  await probar('Llama la misma mesa', 'al final', true, () => llamar(sentados.get(ABIERTA)[0]));
  await probar('Llama otra mesa', 'arriba', false, () => llamar(sentados.get(6)[0]));
  const nuevos = await sentar(OTRA_QUE_PIDE, 1);
  await esperar(SEGUNDOS_TRAS_EL_AVISO * 1000);
  await probar('Otra mesa manda una comanda', 'arriba', false, () => pedir(nuevos));

  // El control: los tres avisos llegaron al teléfono, aunque no se vieran donde estaba.
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.getByText('La mesa llama').first().waitFor({ timeout: 10_000 });
  await boton('← Mesas').tap();
  await boton('Atender la llamada de la mesa 6').waitFor({ timeout: 10_000 });
  await boton(new RegExp(`^Mesa ${OTRA_QUE_PIDE}, .*Comanda`)).waitFor({ timeout: 10_000 });
  decir('Control: la llamada propia, la de la otra mesa y la comanda nueva estaban en el teléfono.');

  const medido = {
    commit: execFileSync('git', ['log', '-1', '--format=%h', '--', 'app', 'frontend/src'], { cwd: RAIZ, encoding: 'utf8' }).trim(),
    fecha: new Date().toISOString().slice(0, 10),
    ancho: ANCHO,
    alto: ALTO,
    platillosPorPersona: PLATILLOS_POR_PERSONA,
    mesaAbierta: ABIERTA,
    segundosTrasElAviso: SEGUNDOS_TRAS_EL_AVISO,
    alturas,
    avisos,
  };
  if (process.argv[2]) writeFileSync(process.argv[2], `${JSON.stringify(medido, null, 2)}\n`);
} finally {
  await navegador.close();
  await servidor.detener();
}
