#!/usr/bin/env node
/**
 * Capturas de T-4.128 (la franja y el pedido primero) contra uvicorn con dos workers. No es parte de la CI.
 *
 *   npm --prefix frontend run build
 *   node frontend/scripts/capturas-franja.mjs <carpeta-de-salida> [ruta-de-otro-dist]
 *
 * Con otro `dist` (construido desde la versión de antes) salen las mismas tomas para comparar; las de la franja se saltan
 * si esa versión no la tiene. Toma, a 390×844: la mesa recién abierta con un pedido de 1, 2 y 4 personas (tres platillos
 * cada una) y dice a qué altura queda «Atender»; la llamada de otra mesa con la pantalla arriba y abajo; y a 320 px con
 * la letra al 200 %, el detalle y la franja. Ni códigos de mesa, ni cifras, ni cookies se imprimen.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { abrirNavegador, ComensalHttp, decir, esperar, hastaQueSeAsiente, limpio, pedir, PersonalDeGuion, PIN_DESARROLLO as PIN, prepararServidor, secreto, SLUG } from './comun.mjs';

const salida = resolve(process.argv[2] ?? 'capturas-franja');
mkdirSync(salida, { recursive: true });
let servidor;
let navegador;
try {
  servidor = await prepararServidor(process.argv[3] ? { dist: resolve(process.argv[3]) } : {});
  const salon = await PersonalDeGuion.entrar(servidor, { persona: 'Lupita', aparato: 'Teléfono de Lupita' });
  const mesas = servidor.mesas();
  const menu = (await pedir(`${servidor.origen}/api/v1/p/menu/${SLUG}`, { puerto: servidor.puerto })).datos;
  const platillos = menu.categorias.flatMap((c) => c.platillos).filter((p) => p.disponible !== false).slice(0, 3);
  const conPedido = async (mesa, personas) => {
    const gente = [];
    for (let i = 0; i < personas; i++) gente.push(await ComensalHttp.sentar(servidor, salon, mesa));
    for (const g of gente) {
      for (const p of platillos) await g.agregar(p.id);
      await g.confirmar();
    }
  };
  const casos = [1, 2, 4].map((personas, i) => ({ personas, mesa: mesas[i] }));
  for (const c of casos) await conPedido(c.mesa, c.personas);

  navegador = await abrirNavegador();
  const pagina = await (await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: 'block' })).newPage();
  await pagina.goto(`${servidor.origen}/staff/${SLUG}`);
  await pagina.getByRole('img', { name: /^Código QR de / }).waitFor();
  const codigo = (await pagina.locator('body').innerText()).match(/[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}/)?.[0];
  await servidor.aprobarAparato(secreto(codigo, 'codigo-de-aparato'), 'Teléfono de las capturas');
  await pagina.getByRole('button', { name: 'Entrar como Marisol' }).click({ timeout: 15_000 });
  for (const d of PIN) await pagina.getByRole('button', { name: d, exact: true }).click();
  await pagina.getByRole('button', { name: 'Entrar', exact: true }).click();
  await pagina.getByRole('heading', { name: 'Mesas' }).waitFor();

  const foto = (nombre) => pagina.screenshot({ path: join(salida, `${nombre}.png`) });
  const abrir = async (mesa) => {
    await hastaQueSeAsiente(pagina, () => pagina.goto(`${servidor.origen}/staff/${SLUG}`));
    await pagina.getByRole('button', { name: new RegExp(`^Mesa ${mesa.numero},`) }).click();
    await pagina.getByRole('button', { name: 'Atender', exact: true }).waitFor();
    await esperar(600);
  };
  const altura = async () => {
    const caja = await pagina.getByRole('button', { name: 'Atender', exact: true }).boundingBox();
    return `${Math.round(caja.y + caja.height)} px (ventana ${pagina.viewportSize().height})`;
  };
  for (const { personas, mesa } of casos) {
    await abrir(mesa);
    await foto(`detalle-${personas}-personas`);
    decir(`con ${personas}: el borde de abajo de «Atender» queda a ${await altura()}`);
  }

  // La llamada de otra mesa con la de cuatro abierta.
  await abrir(casos[2].mesa);
  const otra = await ComensalHttp.sentar(servidor, salon, mesas[4]);
  await otra.http.pedir('POST', '/llamar-mesero');
  await esperar(1500);
  await foto('llama-otra-mesa-arriba');
  await pagina.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 2));
  await esperar(500);
  await foto('llama-otra-mesa-abajo');

  await pagina.setViewportSize({ width: 320, height: 640 });
  await abrir(casos[2].mesa);
  await pagina.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'));
  await esperar(600);
  await foto('320-letra-200-arriba');
  await pagina.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 3));
  await esperar(500);
  await foto('320-letra-200-abajo');
  const franja = pagina.locator('[data-franja] button');
  if (await franja.count()) {
    const medidas = await franja.evaluate((b) => ({ alto: Math.round(b.getBoundingClientRect().height), seCorta: b.scrollWidth > b.clientWidth || b.scrollHeight > b.clientHeight, texto: b.textContent }));
    decir(`franja a 320 px y 200 %: ${JSON.stringify(medidas)}`);
  }
  decir(`Capturas en ${salida}`);
} catch (error) {
  console.error(limpio(error.message));
  process.exitCode = 1;
} finally {
  await navegador?.close();
  await servidor?.detener();
}
