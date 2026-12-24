#!/usr/bin/env node
/**
 * El enlace que comprueba un correo (T-4.58), en un Chromium real contra uvicorn con DOS workers. Corre en la CI
 * (`verificar-todo.mjs`) y a mano.
 *
 *   npm --prefix frontend run build
 *   node frontend/scripts/verificar-correo.mjs
 *
 * Prepara su propio servidor (`comun.mjs`). Ningún correo sale: `servidor_de_guiones.py` los deja en una carpeta, y de ahí
 * se saca el enlace como lo recibiría esa persona. **El pase nunca se imprime.**
 *
 * Comprueba lo que vitest no ve:
 *   1. abrir el enlace, también con `GET`, `HEAD` y un navegador que corre el JavaScript sin tocar nada, no cambia nada;
 *   2. el pase sale de la barra y no va en ninguna dirección, cabecera ni registro de acceso;
 *   3. la página no baja el panel ni el SDK de Firebase, ni habla con nadie fuera de Carta;
 *   4. «Sí, avísenme aquí» y «No es para mí» hacen lo suyo, y un enlace viejo ya no comprueba;
 *   5. un enlace de antes de la mudanza (`carta.cooking/admin/correo`) llega al panel con su pase, sin worker de por medio, y
 *      nada de lo que guarda el navegador lo lleva;
 *   6. a 320 px nada se desborda y todo lo que se toca mide al menos 44 px.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { abrirNavegador, decir, esperar, esperarA, limpio, pedir, prepararServidor, resumirMotor, secreto, SLUG } from './comun.mjs';

let servidor;
const fallos = [];
let corridos = 0;
/** Cuántos pasos corre este guion, corridos más saltados: si no salen éstos, está en rojo. Quien añade uno, cambia el número. */
const PASOS = 25;
function comprobar(nombre, condicion, detalle = '') {
  corridos += 1;
  decir(`  ${condicion ? '✓' : '✗'} ${nombre}${!condicion && detalle ? ` — ${detalle}` : ''}`);
  if (!condicion) fallos.push(nombre);
}

const pases = [];
const carpeta = () => dirname(servidor.dist);

/** El enlace del último correo, como se abre aquí: por HTTP en Chromium (no hay nada delante) y por el frente en WebKit. */
function ultimoEnlace() {
  const buzon = join(carpeta(), 'correos');
  const texto = readFileSync(join(buzon, readdirSync(buzon).sort().at(-1)), 'utf8');
  const [, direccion, ruta, pase] = /https:\/\/([^/\s]+)(\/admin\/correo)#(\S+)/.exec(texto);
  pases.push(secreto(pase, 'pase'));
  return `${new URL(servidor.origenPanel).protocol}//${direccion}${ruta}#${pase}`;
}

async function main() {
  servidor = await prepararServidor();
  const rid = servidor.sql(`select id from restaurante where slug = '${SLUG}'`);
  const estado = async () => (await servidor.admin('GET', `/restaurantes/${rid}/correo`)).datos?.estado;
  const guardar = async (email) => {
    const r = await servidor.admin('PATCH', `/restaurantes/${rid}`, { email });
    if (r.estado !== 200) throw new Error(`No se pudo guardar el correo (HTTP ${r.estado}).`);
    return ultimoEnlace();
  };

  const navegador = await abrirNavegador();
  try {
    const abrir = async (enlace, opciones = {}) => {
      const contexto = await navegador.newContext({ locale: 'es-MX', viewport: { width: 320, height: 568 }, serviceWorkers: 'block', ...opciones });
      const pedidas = [];
      contexto.on('request', (p) => pedidas.push({ url: p.url(), cabeceras: JSON.stringify(p.headers()), cuerpo: p.postData() ?? '' }));
      const pagina = await contexto.newPage();
      await pagina.goto(enlace, { waitUntil: 'load' });
      await pagina.getByRole('heading', { level: 1 }).waitFor();
      return { contexto, pagina, pedidas };
    };
    const titulo = (pagina) => pagina.getByRole('heading', { level: 1 }).innerText();
    const dice = (pagina, texto) => esperarA(async () => (await titulo(pagina)) === texto);
    const tocar = async (pagina, nombre) => {
      await esperar(700); // un toque pegado al cambio de pantalla no cuenta
      await pagina.getByRole('button', { name: nombre }).click();
    };

    console.log('1. Abrir no cambia nada');
    const primero = await guardar('caja@laceiba.example');
    comprobar('guardar otro correo manda uno y espera', (await estado()) === 'esperando', await estado());
    comprobar('el enlace va a la dirección del panel', new URL(primero).origin === servidor.origenPanel, new URL(primero).host);
    for (const metodo of ['GET', 'HEAD']) await pedir(primero, { metodo, puerto: servidor.puerto });
    const uno = await abrir(primero);
    comprobar('pregunta por el restaurante', (await titulo(uno.pagina)) === '¿Te avisamos aquí?' && (await uno.pagina.getByText('«La Ceiba»').count()) > 0);
    // Un programa que aprieta teclas: el foco está en el título, y no en un botón que sólo ignora los toques pegados.
    await esperar(700);
    await uno.pagina.keyboard.press('Enter');
    await esperar(1500);
    comprobar('con GET, HEAD y el JavaScript corriendo, sigue sin comprobar', (await estado()) === 'esperando', await estado());

    console.log('2. El pase, sólo en el cuerpo');
    comprobar('no queda en la barra ni en el historial', !(await uno.pagina.evaluate(() => location.href + document.referrer)).includes('#'));
    comprobar('no va en ninguna dirección ni cabecera', uno.pedidas.every((p) => !p.cabeceras.includes(pases[0]) && !p.url.split('#')[0].includes(pases[0])));
    comprobar('va en el cuerpo de una sola petición', uno.pedidas.filter((p) => p.cuerpo.includes(pases[0])).length === 1);

    console.log('3. Lo que baja');
    const bajado = uno.pedidas.map((p) => new URL(p.url));
    comprobar('nada de fuera de Carta', bajado.every((u) => u.origin === servidor.origenPanel), [...new Set(bajado.map((u) => u.host))].join(', '));
    const trozos = bajado.map((u) => u.pathname).filter((r) => r.startsWith('/panel-assets/') && r.endsWith('.js'));
    comprobar('sí el trozo de la página', trozos.some((r) => r.includes('PantallaCorreo-')), trozos.join(', '));
    // Por contenido: el nombre de un trozo puede cambiar.
    const delPanel = [];
    for (const trozo of trozos) {
      const codigo = readFileSync(join(servidor.dist, trozo), 'utf8');
      if (/identitytoolkit|firebaseapp|Preparando tus? restaurante|Agrega tu carta/.test(codigo) || /AreaConSesion-|proveedor-|firebase/i.test(trozo)) delPanel.push(trozo);
    }
    comprobar('ni el panel ni Firebase', delPanel.length === 0, delPanel.join(', '));

    console.log('4. Los dos botones y un enlace viejo');
    await tocar(uno.pagina, 'Sí, avísenme aquí');
    comprobar('«Sí, avísenme aquí» dice «Listo»', await dice(uno.pagina, 'Listo'), await titulo(uno.pagina));
    comprobar('y queda comprobado', (await estado()) === 'comprobado', await estado());
    await uno.contexto.close();

    const segundo = await guardar('gerencia@laceiba.example');
    comprobar('otro correo vuelve a esperar', (await estado()) === 'esperando', await estado());
    const viejo = await abrir(primero);
    comprobar('el enlace de antes ya no sirve', (await titulo(viejo.pagina)) === 'Este enlace ya no sirve' && (await viejo.pagina.getByRole('button').count()) === 1);
    await viejo.pagina.goto(segundo); // la misma pestaña: sólo cambia el fragmento
    comprobar('abrir el bueno en la misma pestaña lo enseña', await dice(viejo.pagina, '¿Te avisamos aquí?'), await titulo(viejo.pagina));
    await tocar(viejo.pagina, 'No es para mí');
    comprobar('«No es para mí» dice «Entendido»', await dice(viejo.pagina, 'Entendido'), await titulo(viejo.pagina));
    comprobar('y el dueño lo sabe', (await estado()) === 'rechazado', await estado());
    await viejo.pagina.reload();
    comprobar('al recargar pide abrir otra vez el enlace', await dice(viejo.pagina, 'Abre otra vez el enlace'), await titulo(viejo.pagina));
    await viejo.contexto.close();

    console.log('5. Un enlace de antes de la mudanza');
    const tercero = await guardar('socio@laceiba.example');
    const con = await abrir(tercero.replace(servidor.origenPanel, servidor.origen), { serviceWorkers: 'allow' });
    comprobar('la carta lo manda al panel', new URL(con.pagina.url()).origin === servidor.origenPanel, new URL(con.pagina.url()).host);
    comprobar('abre igual', await dice(con.pagina, '¿Te avisamos aquí?'));
    comprobar('sin service worker', (await con.pagina.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)) === 0);
    const guardado = await con.pagina.evaluate(async () => {
      const claves = [];
      for (const nombre of await caches.keys()) for (const p of await (await caches.open(nombre)).keys()) claves.push(p.url);
      return JSON.stringify([claves, { ...localStorage }, { ...sessionStorage }, history.state]);
    });
    comprobar('nada guardado lleva el pase', !guardado.includes(pases.at(-1)));

    console.log('6. A 320 px');
    const medidas = await con.pagina.evaluate(() => ({
      desborde: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      bajos: [...document.querySelectorAll('button, a')].filter((n) => n.getBoundingClientRect().height < 44).length,
    }));
    comprobar('nada se desborda y todo se puede tocar', medidas.desborde <= 0 && medidas.bajos === 0, JSON.stringify(medidas));
    await con.contexto.close();

    const registro = readFileSync(join(carpeta(), 'uvicorn.log'), 'utf8');
    comprobar('el registro de acceso anotó la página y no el pase', registro.includes('/api/v1/admin/correo/ver') && !pases.some((p) => registro.includes(p)));
    comprobar('ni el correo', !registro.includes('laceiba.example'));
  } finally {
    await navegador.close();
  }
}

try {
  await main();
} catch (error) {
  console.log('FALLO —', limpio(error instanceof Error ? error.message : error));
  process.exitCode = 1;
} finally {
  await servidor?.detener();
}
resumirMotor(corridos, PASOS);
if (fallos.length > 0) {
  console.log(`\n${fallos.length} comprobaciones en rojo.`);
  process.exitCode = 1;
} else if (!process.exitCode) console.log('\nTodo en verde.');
