#!/usr/bin/env node
/**
 * Dar de baja un restaurante y volver a abrirlo (T-4.48, US-44) en un Chromium real contra uvicorn con DOS workers.
 * Corre en la CI (`verificar-todo.mjs`) y a mano; con una carpeta, deja además las capturas a 2x.
 *
 *   npm --prefix frontend run build
 *   node frontend/scripts/verificar-baja.mjs [carpeta-de-capturas]
 *
 * El panel es el de verdad, servido por Vite con una página temporal que sólo cambia quién es el dueño (aquí no hay
 * Firebase): `guion-baja.html` + `guion-baja.tsx` en `node_modules/.guiones/baja/`, que se borran al terminar. «Entrar con Google» entrega el token
 * con `.ahora`, que `servidor_de_guiones.py` cuenta como recién entrado. El comensal usa el build que sirve la API. Vite se
 * abre en `panel.localhost`: su proxy conserva ese nombre, y por él la API sabe que le habla el panel (ADR-023).
 *
 * Comprueba: el QR enseña la carta → con una mesa abierta no hay baja y se dice cuál → con la mesa libre pide entrar
 * otra vez y nada se manda solo → dada de baja el QR ya no entra y la carta se sigue descargando → «Volver a abrir» y
 * el mismo QR deja entrar a la mesa → otra baja antes de 24 h se niega con la hora → todo cabe a 320 px con el teclado
 * abierto y los controles miden 44 px. **El código de mesa y las cifras nunca se imprimen.**
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  abrirNavegador,
  ComensalHttp,
  decir,
  esperar,
  esperarA,
  limpio,
  PersonalDeGuion,
  prepararServidor,
  RAIZ,
  resumirMotor,
  SLUG,
  unirseEnPantalla,
} from './comun.mjs';

const frontend = join(RAIZ, 'frontend');
const capturas = process.argv[2] ? resolve(process.argv[2]) : null;
if (capturas) mkdirSync(capturas, { recursive: true });

const fallos = [];
let comprobaciones = 0;
/** Cuántos pasos corre este guion, corridos más saltados: si no salen éstos, está en rojo. Quien añade uno, cambia el número. */
const PASOS = 39;
function comprobar(nombre, condicion, detalle = '') {
  comprobaciones += 1;
  decir(`  ${condicion ? '✓' : '✗'} ${nombre}${!condicion && detalle ? ` — ${detalle}` : ''}`);
  if (!condicion) fallos.push(nombre);
}

// Fuera de `frontend/src` y de lo que otros guiones copian (`construccion.mjs` copia todo `frontend/` menos `node_modules`
// y `dist`): con la página ahí, una copia a la vez fallaba con ENOENT al borrarse (T-4.137).
const carpetaDelGuion = join(frontend, 'node_modules', '.guiones', 'baja');
const paginaDelGuion = join(carpetaDelGuion, 'guion-baja.html');
const entradaDelGuion = join(carpetaDelGuion, 'guion-baja.tsx');
const borrarTemporales = () => {
  rmSync(carpetaDelGuion, { recursive: true, force: true });
};

/** Un `MemoryRouter`: la dirección se queda en `guion-baja.html`, así que una recarga de Vite vuelve a esta página. */
function escribirPagina() {
  mkdirSync(carpetaDelGuion, { recursive: true });
  writeFileSync(
    paginaDelGuion,
    '<!doctype html><html lang="es"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/><title>guion</title></head><body><div id="app"></div><script type="module" src="./guion-baja.tsx"></script></body></html>',
  );
  writeFileSync(
    entradaDelGuion,
    `import '../../../src/compartido/tokens.css';
import '../../../src/compartido/base.css';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import AreaOperador from '../../../src/admin/Area';

const token = (window as unknown as { __token: string }).__token;
const usuario = { correo: 'dueno@guion.local', nombre: 'Dueño' };
const nada = async () => {};
const proveedor = {
  suscribir: (alCambiar: (u: typeof usuario | null, t: string | null) => void) => {
    queueMicrotask(() => alCambiar(usuario, token));
    return () => {};
  },
  entrarConGoogle: nada,
  enviarEnlace: nada,
  esEnlace: async () => false,
  completarEnlace: nada,
  entrarOtraVezConGoogle: async () => token + '.ahora',
  completarEnlaceOtraVez: async () => token + '.ahora',
  renovar: async () => token,
  salir: nada,
};
createRoot(document.getElementById('app')!).render(
  <MemoryRouter initialEntries={['/admin/ajustes']}>
    <Routes>
      <Route path="/admin/*" element={<AreaOperador fabrica={async () => proveedor} />} />
    </Routes>
  </MemoryRouter>,
);
`,
  );
}

/** ¿Algo dentro de `raiz` se sale a lo ancho, o algún control mide menos de 44 px? */
const medir = (pagina, selector) =>
  pagina.evaluate((s) => {
    const raiz = document.querySelector(s);
    const ancho = document.documentElement.clientWidth;
    const desbordan = [...raiz.querySelectorAll('*')]
      .filter((el) => !el.closest('header') || el.tagName !== 'BUTTON')
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && (r.right > ancho + 0.5 || r.left < -0.5);
      })
      .map((el) => `${el.tagName} ${el.textContent.slice(0, 30)}`);
    const cortados = [...raiz.querySelectorAll('button, a')].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent.slice(0, 30));
    const chicos = [...raiz.querySelectorAll('button, a, input')]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height < 43.5;
      })
      .map((el) => `${el.tagName} ${el.textContent.slice(0, 30)}`);
    return { desbordan: [...desbordan, ...cortados], chicos, ancho: document.documentElement.scrollWidth - ancho };
  }, selector);

async function main() {
  const servidor = await prepararServidor();
  let vite = null;
  let navegador = null;
  process.on('exit', borrarTemporales);
  try {
    escribirPagina();
    const { createServer } = await import(pathToFileURL(join(frontend, 'node_modules', 'vite', 'dist', 'node', 'index.js')).href);
    vite = await createServer({
      root: frontend,
      // Derecho a uvicorn: en WebKit `origen` es el frente con HTTPS, cuyo certificado Vite no aceptaría.
      server: { port: 0, host: '127.0.0.1', proxy: { '/api': { target: `http://localhost:${servidor.puerto}` } } },
      logLevel: 'error',
    });
    await vite.listen();
    const panel = `http://panel.localhost:${vite.httpServer.address().port}/node_modules/.guiones/baja/guion-baja.html`;

    const [mesa] = servidor.mesas();
    const qr = `${servidor.origen}/m/${encodeURIComponent(mesa.codigo)}`;
    const activo = () => servidor.sql(`select activo from restaurante where slug = '${SLUG}'`) === 't';
    const personal = await PersonalDeGuion.entrar(servidor);

    navegador = await abrirNavegador();
    const telefono = { locale: 'es-MX', timezoneId: 'America/Mexico_City', reducedMotion: 'reduce', viewport: { width: 390, height: 844 }, deviceScaleFactor: capturas ? 2 : 1 };
    const contextoDueno = await navegador.newContext({ ...telefono, acceptDownloads: true });
    await contextoDueno.addInitScript((token) => {
      window.__token = token;
      // Cuántas veces entra cada título a la página: una pantalla montada dos veces se lee dos veces.
      window.__titulos = [];
      new MutationObserver((cambios) => {
        for (const c of cambios)
          for (const nodo of c.addedNodes)
            if (nodo.nodeType === 1) for (const h of nodo.matches('h1') ? [nodo] : nodo.querySelectorAll('h1')) window.__titulos.push(h.textContent);
      }).observe(document, { childList: true, subtree: true });
    }, servidor.token);
    const dueno = await contextoDueno.newPage();
    const errores = [];
    dueno.on('pageerror', (e) => errores.push(e.message));
    let bajasPedidas = 0;
    dueno.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/baja')) bajasPedidas += 1;
    });
    const captura = async (nombre, pagina = dueno) => {
      if (!capturas) return;
      await esperar(400);
      await pagina.screenshot({ path: join(capturas, `${nombre}.png`) });
    };
    const hoja = dueno.getByRole('dialog');
    const ve = (localizador, plazo = 15_000) => localizador.waitFor({ timeout: plazo }).then(() => true, () => false);
    const veTexto = (texto) => ve(dueno.getByText(texto, { exact: false }).first());
    const montajes = (titulo) => dueno.evaluate((t) => window.__titulos.filter((x) => x === t).length, titulo);

    const comensal = await (await navegador.newContext(telefono)).newPage();
    const unirme = comensal.getByRole('button', { name: /^Unirme a la mesa \d+$/ });

    console.log('1. Antes de la baja');
    await comensal.goto(qr);
    comprobar('el QR enseña la carta y ofrece unirse', await ve(unirme));

    console.log('2. Con una mesa abierta');
    await ComensalHttp.sentar(servidor, personal, mesa);
    await dueno.goto(panel);
    const abrir = dueno.getByRole('button', { name: 'Dar de baja La Ceiba' });
    comprobar('la sección está al final de Ajustes', await ve(abrir, 60_000));
    await abrir.scrollIntoViewIfNeeded();
    await captura('1-ajustes');
    await abrir.click();
    comprobar('la hoja dice qué mesa cerrar', await ve(hoja.getByText(`Primero cierra la mesa ${mesa.numero}`)));
    comprobar('y no enseña el campo del nombre', (await hoja.getByRole('textbox').count()) === 0);
    await captura('2-mesa-abierta');
    await hoja.getByRole('button', { name: 'No, dejarlo abierto' }).click();
    await personal.liberar(mesa.numero);

    console.log('3. La baja');
    await abrir.click();
    const campo = hoja.getByLabel('Para confirmar, escribe el nombre: La Ceiba');
    comprobar('con las mesas libres pide el nombre', await ve(campo));
    await campo.fill('la ceiba');
    await captura('3-hoja');
    await hoja.getByRole('button', { name: 'Dar de baja', exact: true }).click();
    comprobar('el servidor pide entrar otra vez y la hoja cambia de paso', await ve(dueno.getByRole('dialog', { name: 'Entra otra vez' })));
    comprobar('sin haber dado la baja', activo());
    await captura('4-entra-otra-vez');
    await hoja.getByRole('button', { name: 'Enviarme un enlace al correo' }).click();
    comprobar('con el enlace dice a dónde llegó y que nada cambió', (await veTexto('Te mandamos un enlace a dueno@guion.local')) && activo());
    await captura('4b-enlace-enviado');
    await hoja.getByRole('button', { name: 'Entendido' }).click();
    await abrir.click();
    await campo.fill('la ceiba');
    await hoja.getByRole('button', { name: 'Dar de baja', exact: true }).click();
    await hoja.getByRole('button', { name: 'Entrar con Google' }).click();
    comprobar('al volver lo dice', await veTexto('Listo, ya entraste otra vez'));
    await esperar(800); // pasado el rato en que «Dar de baja» ignora los toques
    comprobar('y nada se mandó solo', activo());
    const antesDeEnter = bajasPedidas;
    await campo.press('Enter');
    await esperar(800);
    comprobar('Enter con el nombre escrito y recién entrado no da la baja', bajasPedidas === antesDeEnter && activo());
    await hoja.getByRole('button', { name: 'Dar de baja', exact: true }).click();
    const titulo = dueno.getByRole('heading', { name: 'La Ceiba está de baja' });
    comprobar('queda dada de baja', (await ve(titulo)) && !activo());
    comprobar('el título tiene el foco', await esperarA(() => titulo.evaluate((h) => h === document.activeElement), { plazo: 3000 }));
    comprobar('sin navegación del panel', (await dueno.getByRole('navigation', { name: 'Secciones del panel' }).count()) === 0);
    comprobar('la pantalla se monta una sola vez', (await montajes('La Ceiba está de baja')) === 1, `${await montajes('La Ceiba está de baja')} veces`);
    await captura('5-dada-de-baja');

    const [descarga] = await Promise.all([dueno.waitForEvent('download'), dueno.getByRole('button', { name: 'Descargar mi carta' }).click()]);
    const filas = readFileSync(await descarga.path(), 'utf8').trim().split('\n').length;
    comprobar('la carta se descarga con el nombre del servidor y sus platillos', /^carta-.*\.csv$/.test(descarga.suggestedFilename()) && filas > 20, `${descarga.suggestedFilename()}, ${filas} filas`);

    console.log('4. Dada de baja, el QR no entra');
    await comensal.reload();
    comprobar('el teléfono del comensal dice que no encuentra la mesa', await ve(comensal.getByRole('heading', { name: 'No encontramos esta mesa' })));
    comprobar('y no ofrece unirse', (await unirme.count()) === 0);

    console.log('5. Volver a abrir');
    await dueno.getByRole('button', { name: 'Volver a abrir' }).click();
    comprobar('regresa a Ajustes con su navegación', (await ve(dueno.getByRole('heading', { name: 'Ajustes' }))) && (await ve(dueno.getByRole('navigation', { name: 'Secciones del panel' }))) && activo());
    comprobar('sin la hoja abierta', (await dueno.getByRole('dialog').count()) === 0);
    comprobar('lo anuncia', await veTexto('La Ceiba ya está funcionando'));
    const tituloAjustes = dueno.getByRole('heading', { name: 'Ajustes' });
    comprobar('y el foco va al título que queda', await esperarA(() => tituloAjustes.evaluate((h) => h === document.activeElement), { plazo: 3000 }));
    await comensal.reload();
    comprobar('el mismo QR vuelve a enseñar la carta', await ve(unirme));
    const { cifras } = await personal.darEntrada(mesa.numero);
    await unirseEnPantalla(comensal, cifras);
    comprobar('y deja entrar a la mesa', await ve(comensal.getByRole('button', { name: 'Mi mesa', exact: true })));
    await personal.liberar(mesa.numero);

    console.log('6. Otra baja antes de 24 horas');
    await abrir.click();
    await campo.fill('La Ceiba');
    await hoja.getByRole('button', { name: 'Dar de baja', exact: true }).click();
    const aviso = hoja.getByRole('alert');
    await ve(aviso);
    const dicho = await aviso.innerText().catch(() => '');
    // Si la medianoche del restaurante cae entre reabrir y esta lectura, «mañana» ya es «hoy» (o no cae en esos días).
    const reloj = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Mexico_City', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
    const enElBorde = /^(23:5|00:0)/.test(reloj);
    comprobar(
      'dice cuándo se puede, en la hora del restaurante',
      /Podrás dar la baja mañana a las? \d{1,2}:\d{2}\./.test(dicho) ||
        (enElBorde && /Podrás dar la baja hoy a las? \d{1,2}:\d{2}\.|Todavía no puedes dar la baja/.test(dicho)),
      dicho,
    );
    comprobar('y sigue funcionando', activo());

    console.log('7. A 320 px con el teclado abierto');
    await dueno.setViewportSize({ width: 320, height: 568 });
    await campo.focus();
    await dueno.setViewportSize({ width: 320, height: 300 }); // el teclado se come media ventana
    let m = await medir(dueno, '[role="dialog"]');
    comprobar('en la hoja nada se sale ni se corta', m.desbordan.length === 0, m.desbordan.join(' | '));
    comprobar('y los controles miden 44 px', m.chicos.length === 0, m.chicos.join(' | '));
    for (const nombre of ['Dar de baja', 'No, dejarlo abierto']) {
      const boton = hoja.getByRole('button', { name: nombre, exact: true });
      await boton.scrollIntoViewIfNeeded();
      const caja = await boton.boundingBox();
      comprobar(`«${nombre}» se alcanza desplazando la hoja`, caja !== null && caja.y >= 0 && caja.y + caja.height <= 300.5, JSON.stringify(caja));
    }
    await captura('6-320-teclado');
    await hoja.getByRole('button', { name: 'No, dejarlo abierto' }).click();
    await dueno.setViewportSize({ width: 320, height: 568 });
    m = await medir(dueno, 'main');
    comprobar('Ajustes cabe a 320 px', m.ancho <= 0 && m.desbordan.length === 0, m.desbordan.join(' | '));

    // Como si hubieran pasado dos días (las dos horas juntas: la base exige que reabrir sea posterior a pedir).
    servidor.sql(`update baja_restaurante set pedida_en = pedida_en - interval '2 days', deshecha_en = deshecha_en - interval '2 days' where deshecha_en is not null`);
    await abrir.click();
    await campo.fill('La Ceiba');
    await hoja.getByRole('button', { name: 'Dar de baja', exact: true }).click();
    comprobar('pasado el plazo se puede otra vez', await ve(titulo));
    m = await medir(dueno, 'main');
    comprobar('la pantalla dada de baja cabe a 320 px', m.ancho <= 0 && m.desbordan.length === 0, m.desbordan.join(' | '));
    comprobar('y sus controles miden 44 px', m.chicos.length === 0, m.chicos.join(' | '));
    await captura('7-320-dada-de-baja');

    console.log('8. A 320 px con un nombre larguísimo sin espacios');
    const largo = 'W'.repeat(200); // el peor caso: el máximo que admite un nombre, sin espacios y con la letra más ancha
    await dueno.getByRole('button', { name: 'Volver a abrir' }).click();
    await ve(dueno.getByRole('heading', { name: 'Ajustes' }));
    servidor.sql(`update restaurante set nombre = '${largo}' where slug = '${SLUG}'`);
    await dueno.goto(panel); // el panel relee el nombre
    const abrirLargo = dueno.getByRole('button', { name: `Dar de baja ${largo}` });
    comprobar('el botón lleva el nombre entero', await ve(abrirLargo, 60_000));
    m = await medir(dueno, 'main');
    comprobar('Ajustes cabe', m.ancho <= 0 && m.desbordan.length === 0, m.desbordan.join(' | '));
    await abrirLargo.click();
    await ve(hoja.getByRole('textbox'));
    m = await medir(dueno, '[role="dialog"]');
    comprobar('la hoja cabe', m.desbordan.length === 0, m.desbordan.join(' | '));
    await hoja.getByRole('textbox').fill('x');
    const dar = hoja.getByRole('button', { name: 'Dar de baja', exact: true });
    await dar.scrollIntoViewIfNeeded().catch(() => {});
    const alcanza = await dar.evaluate((b) => {
      const r = b.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= window.innerHeight && b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    });
    comprobar('«Dar de baja» queda al alcance del dedo', alcanza);
    await captura('8-320-nombre-largo');

    comprobar('ningún error en la página del panel', errores.length === 0, errores.join(' | '));
  } finally {
    await navegador?.close();
    await vite?.close();
    borrarTemporales();
    await servidor.detener();
  }
}

await main().catch((error) => {
  console.log(limpio(`FALLO — ${error instanceof Error ? error.message : error}`));
  process.exitCode = 1;
});
const interrumpido = Boolean(process.exitCode);
const completos = resumirMotor(comprobaciones, PASOS);
if (interrumpido) {
  console.log(`✗ Se detuvo tras ${comprobaciones} comprobaciones.`);
} else if (fallos.length > 0) {
  console.log(`✗ ${fallos.length} de ${comprobaciones} comprobaciones fallaron.`);
  process.exitCode = 1;
} else if (completos) {
  console.log(`✓ ${comprobaciones} de ${comprobaciones} comprobaciones.`);
}
