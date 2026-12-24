#!/usr/bin/env node
/**
 * Que el panel no dependa de Google para abrir (T-4.42, AC-43.15, ADR-023 §8), en un Chromium que se presenta como un
 * iPhone y como un Pixel, contra uvicorn con DOS workers y `TRUSTED_TYPES=exigir`, detrás del frente de
 * `verificar-panel.mjs`. Google es el de `google.mjs`: nada sale a internet.
 *
 *   npm --prefix frontend ci
 *   node frontend/scripts/verificar-google.mjs            # comprueba
 *   node frontend/scripts/verificar-google.mjs --medir    # además espera entero el bloqueo de antes, tres veces
 *
 *   1. con la sesión abierta, el panel abre igual con Google bien, con sus políticas renombradas y con su segundo
 *      archivo cortado. Control: con el arranque del SDK tal cual, cortado, sigue sin abrir a los ocho segundos;
 *   2. sin sesión y con Google cortado, el botón de Google se suelta a los 15 s y ofrece el correo, y por ahí se entra;
 *   3. la ventana de Google, con el bloqueo de ventanas del navegador encendido y Google lento: el botón espera y la
 *      ventana abre dentro del toque. Control: sin prepararlo antes, el navegador la bloquea;
 *   4. el regreso por redirección, cuando el navegador no abre ventanas;
 *   5. «Entra otra vez» de la baja de un restaurante;
 *   6. en las dos direcciones el navegador rechaza convertir texto en código y avisa, y en todo lo anterior no hubo ni un
 *      aviso.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { abrirNavegador, decir, dispositivo, esperar, esperarA, limpio, prepararServidor, resumirMotor, soloChromium } from './comun.mjs';
import { construir, sustituir } from './construccion.mjs';
import { abrirFrente, POLITICA_DE_ACCESO, PROVEEDOR_FALSO, tokenDeDuena, CORREO_DE_LA_DUENA } from './frente.mjs';

soloChromium('verificar-google');

const MEDIR = process.argv.includes('--medir');
/** Con Google cortado el SDK espera 30 s o más (`NETWORK_TIMEOUT`): lo que abre antes de esto no lo esperó. */
const SIN_ESPERAR_MS = 8_000;
const TELEFONOS = ['iPhone 14', 'Pixel 7'];

const fallos = [];
let corridos = 0;
/** Cuántos pasos corre este guion, corridos más saltados: si no salen éstos, está en rojo. Quien añade uno, cambia el número. */
const PASOS = 23;
function comprobar(nombre, condicion, detalle = '') {
  corridos += 1;
  decir(`  ${condicion ? '✓' : '✗'} ${nombre}${!condicion && detalle ? ` — ${detalle}` : ''}`);
  if (!condicion) fallos.push(nombre);
}

const resolver = (frontend) => join(frontend, 'src', 'admin', 'acceso', 'resolver.ts');
const segundos = (ms) => `${(ms / 1000).toFixed(1)} s`;

async function main() {
  const carpeta = mkdtempSync(join(tmpdir(), 'carta-google-'));
  const limpiar = () => rmSync(carpeta, { recursive: true, force: true });
  process.on('exit', limpiar);
  let frente;
  let servidor;
  let navegador;
  try {
    const [hoy, comoElSdk, sinPreparar] = await Promise.all([
      construir(carpeta, 'hoy'),
      construir(carpeta, 'como-el-sdk', { ajustar: (f) => sustituir(resolver(f), "if (typeof delSdk !== 'function')", 'if (delSdk)') }),
      construir(carpeta, 'sin-preparar', { ajustar: (f) => sustituir(resolver(f), 'if (!creado?.antesDelToque) return true;', 'return true;') }),
    ]);
    const token = tokenDeDuena();
    frente = await abrirFrente({ token, uid: 'duena' });
    servidor = await prepararServidor({
      dist: hoy,
      token,
      entorno: { DOMINIO: new URL(frente.carta).host, DOMINIO_PANEL: new URL(frente.panel).host, TRUSTED_TYPES: 'exigir', ...POLITICA_DE_ACCESO },
    });
    const puertos = {
      hoy: servidor.puerto,
      comoElSdk: (await servidor.arrancarOtra({ dist: comoElSdk, nombre: 'como-el-sdk' })).puerto,
      sinPreparar: (await servidor.arrancarOtra({ dist: sinPreparar, nombre: 'sin-preparar' })).puerto,
    };
    const publicar = (version) => (frente.estado.destino = puertos[version]);
    const google = frente.google.codigo;
    const conGoogle = (cambios = {}) =>
      Object.assign(google.estado, { segundo: 'bien', demora: 0, politicas: { cargador: 'gapi#gapi', marcos: 'goog#html' } }, cambios);

    // Playwright apaga el bloqueo de ventanas y su Chromium sin pantalla no lo trae; el teléfono del dueño lo tiene
    // encendido. `channel: 'chromium'` es el navegador entero, que también instala `playwright install chromium`.
    navegador = await abrirNavegador({ ...frente.opciones, channel: 'chromium', ignoreDefaultArgs: ['--disable-popup-blocking'] });
    const avisos = [];
    const telefono = async (nombre, alEmpezar) => {
      const contexto = await navegador.newContext({ ...dispositivo(nombre), locale: 'es-MX' });
      contexto.setDefaultTimeout(45_000);
      await contexto.exposeBinding('__anotarAviso', (_, regla) => void avisos.push(regla));
      await contexto.addInitScript(() => {
        addEventListener('securitypolicyviolation', (e) => window.__anotarAviso(`${e.effectiveDirective} en ${e.sourceFile.split('/').at(-1)}:${e.lineNumber}`));
      });
      if (alEmpezar) await contexto.addInitScript(alEmpezar);
      return contexto;
    };

    let enlacesUsados = 0;
    const enlaceDelCorreo = () => {
      enlacesUsados += 1;
      return `${frente.google.enlaces.at(-1)}?apiKey=${PROVEEDOR_FALSO.VITE_FIREBASE_API_KEY}&oobCode=codigo-${enlacesUsados}&mode=signIn&lang=es`;
    };
    const elMenu = (pagina) => pagina.getByRole('heading', { name: 'Menú', exact: true });
    const adentro = (pagina, timeout = 45_000) => elMenu(pagina).waitFor({ timeout }).then(() => true, () => false);
    // Por su texto y no por su nombre accesible: mientras espera, el botón esconde el texto detrás de la espera.
    const botonDeGoogle = (pagina) => pagina.locator('button', { hasText: 'Entrar con Google' });
    async function entrarPorCorreo(pagina) {
      await pagina.goto(`${frente.panel}/admin`);
      await pagina.locator('#correo-acceso').fill(CORREO_DE_LA_DUENA);
      await pagina.getByRole('button', { name: 'Enviar enlace' }).click();
      await pagina.getByText('Te enviamos un enlace a').waitFor();
      await pagina.goto(enlaceDelCorreo());
      return adentro(pagina);
    }
    /** Lo que tarda en abrir el panel una página nueva de un teléfono que ya tiene la sesión. */
    async function abrir(contexto, plazo) {
      const pagina = await contexto.newPage();
      const desde = performance.now();
      await pagina.goto(`${frente.panel}/admin`);
      const abrio = await adentro(pagina, plazo);
      const ms = performance.now() - desde;
      const queLee = abrio ? 'Menú' : (await pagina.locator('main, #app').first().innerText()).replace(/\s+/g, ' ').slice(0, 80);
      await pagina.close();
      return { abrio, ms, queLee };
    }

    console.log('1. Con la sesión abierta');
    publicar('hoy');
    conGoogle();
    const conSesion = await Promise.all(TELEFONOS.map((nombre) => telefono(nombre)));
    for (const contexto of conSesion) await entrarPorCorreo(await contexto.newPage());
    for (const [caso, cambios] of [
      ['Google como hoy', {}],
      ['Google cambia el nombre de sus políticas', { politicas: { cargador: 'otra#gapi', marcos: 'otra#html' } }],
      ['el segundo archivo de Google no llega', { segundo: 'cortado' }],
    ]) {
      conGoogle(cambios);
      const antes = google.peticiones.segundo;
      const tiempos = await Promise.all(conSesion.map((contexto) => abrir(contexto, SIN_ESPERAR_MS)));
      // @ac AC-43.15
      comprobar(
        `${caso}: el panel abre sin esperar (${tiempos.map((t, i) => `${TELEFONOS[i]}, ${segundos(t.ms)}`).join('; ')})`,
        tiempos.every((t) => t.abrio),
        JSON.stringify(tiempos),
      );
      comprobar(`${caso}: y el teléfono sí le pidió su código a Google`, await esperarA(() => google.peticiones.segundo > antes, { plazo: 5000 }));
    }
    publicar('comoElSdk');
    conGoogle({ segundo: 'cortado' });
    {
      const r = await abrir(conSesion[0], SIN_ESPERAR_MS);
      comprobar('control: con el arranque del SDK tal cual, ese mismo corte deja el panel sin abrir', !r.abrio, `${segundos(r.ms)}, ${r.queLee}`);
    }
    if (MEDIR) {
      const tres = await Promise.all([1, 2, 3].map(() => abrir(conSesion[0], 100_000)));
      decir(`  · medido, antes de T-4.42 y con el segundo archivo cortado, abre a los ${tres.map((t) => segundos(t.ms)).join(', ')}`);
      publicar('hoy');
      const ahora = [];
      for (let i = 0; i < 3; i += 1) ahora.push(await abrir(conSesion[0], 100_000));
      decir(`  · medido, hoy, igual cortado: ${ahora.map((t) => segundos(t.ms)).join(', ')}`);
    }
    publicar('hoy');

    console.log('2. Sin sesión y sin Google');
    {
      conGoogle({ segundo: 'cortado' });
      const pagina = await (await telefono('iPhone 14')).newPage();
      await pagina.goto(`${frente.panel}/admin`);
      await pagina.locator('#correo-acceso').fill(CORREO_DE_LA_DUENA);
      comprobar('el botón de Google espera', await botonDeGoogle(pagina).isDisabled());
      comprobar('el del correo ya sirve', await pagina.getByRole('button', { name: 'Enviar enlace' }).isEnabled());
      // Antes de que el SDK se rinda por su cuenta (30 s): el plazo es nuestro.
      const desde = performance.now();
      const seSolto = await esperarA(() => botonDeGoogle(pagina).isEnabled(), { plazo: 22_000 });
      // @ac AC-43.15
      comprobar(
        'Google no llega: su botón se suelta y la pantalla ofrece el enlace del correo',
        seSolto && (await pagina.getByText('Google está tardando.').isVisible()),
        `${seSolto}, ${segundos(performance.now() - desde)}`,
      );
      // @ac AC-43.15
      comprobar('y por el enlace del correo se entra', await entrarPorCorreo(pagina));
      await pagina.context().close();
    }

    console.log('3. La ventana de Google, con el bloqueo de ventanas encendido');
    /** Google tarda más de lo que dura un toque para `window.open` (cinco segundos en Chromium). */
    async function conVentana(version) {
      publicar(version);
      conGoogle({ demora: 6500 });
      const antes = { ...google.peticiones };
      const contexto = await telefono('iPhone 14');
      const pagina = await contexto.newPage();
      await pagina.goto(`${frente.panel}/admin`);
      const boton = botonDeGoogle(pagina);
      await boton.waitFor();
      const esperaba = await boton.isDisabled();
      await boton.click();
      // Sin tocar la página hasta que Google reciba algo: cada consulta de Playwright cuenta como un gesto de la persona
      // y volvería a dejar abrir la ventana.
      await esperarA(() => google.peticiones.ventana > antes.ventana || google.peticiones.redireccion > antes.redireccion, { plazo: 20_000 });
      const entro = await adentro(pagina);
      await contexto.close();
      return { esperaba, entro, ventanas: google.peticiones.ventana - antes.ventana, redirecciones: google.peticiones.redireccion - antes.redireccion };
    }
    {
      const r = await conVentana('hoy');
      comprobar('con Google lento el botón espera a que esté listo', r.esperaba, JSON.stringify(r));
      // @ac AC-43.15
      comprobar('al tocarlo abre la ventana y se entra', r.entro && r.ventanas === 1 && r.redirecciones === 0, JSON.stringify(r));
      const control = await conVentana('sinPreparar');
      comprobar('control: si no se prepara antes, el navegador bloquea la ventana', !control.esperaba && control.ventanas === 0 && control.redirecciones === 1, JSON.stringify(control));
    }

    console.log('4. El regreso por redirección');
    publicar('hoy');
    for (const nombre of TELEFONOS) {
      conGoogle();
      const antes = { ...google.peticiones };
      const contexto = await telefono(nombre, () => void (window.open = () => null));
      const pagina = await contexto.newPage();
      await pagina.goto(`${frente.panel}/admin`);
      await botonDeGoogle(pagina).click();
      const entro = await adentro(pagina);
      // @ac AC-43.15
      comprobar(`${nombre}: sin ventanas va a Google, vuelve y queda dentro`, entro && google.peticiones.redireccion - antes.redireccion === 1 && google.peticiones.ventana === antes.ventana);
      await contexto.close();
    }

    console.log('5. «Entra otra vez», de la baja de un restaurante');
    {
      conGoogle({ demora: 1500 });
      const antes = google.peticiones.ventana;
      const pagina = await conSesion[0].newPage();
      await pagina.goto(`${frente.panel}/admin/ajustes`);
      await pagina.getByRole('button', { name: /^Dar de baja / }).click();
      const hoja = pagina.getByRole('dialog');
      const campo = hoja.getByLabel(/^Para confirmar, escribe el nombre/);
      await campo.fill('La Ceiba');
      await hoja.getByRole('button', { name: 'Dar de baja' }).click();
      await hoja.getByText('Por seguridad, antes de dar de baja').waitFor();
      await botonDeGoogle(hoja).click();
      await hoja.getByText('Listo, ya entraste otra vez.').waitFor();
      comprobar('la ventana abre y la hoja sigue donde estaba, sin dar nada de baja', google.peticiones.ventana - antes === 1 && servidor.sql("select activo from restaurante where slug = 'la-ceiba'") === 't');
      await esperar(900); // la hoja ignora los toques recién vuelta
      await hoja.getByRole('button', { name: 'Dar de baja' }).click();
      // @ac AC-43.15
      comprobar('y con esa entrada el servidor acepta la baja', await esperarA(() => servidor.sql("select activo from restaurante where slug = 'la-ceiba'") === 'f'));
      await pagina.close();
    }

    console.log('6. La orden al navegador, en las dos direcciones');
    comprobar('en todo lo anterior la política no detuvo ni avisó de nada', avisos.length === 0, [...new Set(avisos)].join(' · '));
    {
      const contexto = await telefono('Pixel 7');
      // Sin esto, «ni un aviso» saldría en verde con una escucha que no oye.
      const avisaron = async (desde) => {
        await esperarA(() => avisos.length >= desde + 2, { plazo: 5000 });
        return avisos.slice(desde).filter((a) => a.startsWith('require-trusted-types-for ')).length === 2;
      };
      const intentos = (pagina) =>
        pagina.evaluate(() => {
          const que = (hacer) => {
            try {
              hacer();
              return 'pasa';
            } catch (error) {
              return error.name;
            }
          };
          return {
            marcado: que(() => (document.createElement('p').innerHTML = '<b>x</b>')),
            guion: que(() => (document.createElement('script').src = '/x.js')),
            politicaPropia: que(() => trustedTypes.createPolicy('otra', {})),
          };
        });
      const carta = await contexto.newPage();
      await carta.goto(frente.carta);
      const worker = await carta.evaluate(() => navigator.serviceWorker.ready.then((r) => new URL(r.active.scriptURL).pathname));
      comprobar('la carta registra su worker con la política «carta»', worker === '/sw.js' && avisos.length === 0, `${worker} ${avisos.join()}`);
      const enLaCarta = await intentos(carta);
      const enLaCartaAvisa = await avisaron(0);
      // @ac AC-43.15
      comprobar('la carta rechaza el marcado, el script y cualquier otra política', Object.values(enLaCarta).every((r) => r === 'TypeError'), JSON.stringify(enLaCarta));
      const panel = await contexto.newPage();
      await panel.goto(`${frente.panel}/admin`);
      const antesDelPanel = avisos.length;
      const enElPanel = await intentos(panel);
      // @ac AC-43.15
      comprobar('el panel rechaza el marcado y el script, y deja a Google crear las suyas', enElPanel.marcado === 'TypeError' && enElPanel.guion === 'TypeError' && enElPanel.politicaPropia === 'pasa', JSON.stringify(enElPanel));
      comprobar('control: en las dos, esos intentos sí avisan', enLaCartaAvisa && (await avisaron(antesDelPanel)), avisos.join(' · '));
    }
    if (frente.google.desconocidas.length) decir(`  (el proveedor simulado no conocía: ${[...new Set(frente.google.desconocidas)].join(', ')})`);
  } finally {
    await navegador?.close();
    frente?.cerrar();
    await servidor?.detener();
    process.off('exit', limpiar);
    limpiar();
  }

  if (fallos.length) {
    console.log(`\n${fallos.length} comprobación(es) fallaron.`);
    process.exitCode = 1;
    return;
  }
  if (corridos === PASOS) console.log('\nTodo en verde.');
}

await main().catch((error) => {
  console.error(limpio(error?.stack ?? error).split('\n').slice(0, 12).join('\n'));
  process.exitCode = 1;
});
resumirMotor(corridos, PASOS);
