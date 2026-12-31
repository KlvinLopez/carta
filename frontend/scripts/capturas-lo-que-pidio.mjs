#!/usr/bin/env node
/**
 * Capturas de T-4.131: «Mi mesa» en cada fase y «Mi cuenta» cerrada por la persona y por el personal, contra uvicorn con dos
 * workers, base nueva y la semilla.
 *
 *   npm --prefix frontend ci && npm --prefix frontend run build
 *   node frontend/scripts/capturas-lo-que-pidio.mjs <carpeta>
 *
 * Cada captura espera antes lo que dice su nombre y falla si no está (o si está lo que no debe). Salen dos por pantalla: a
 * 390 px con la letra al 100 % y a 320 px al 200 %, de la página entera. Además dice cuántas lecturas de la cuenta hizo el
 * teléfono en cada paso, comprueba que abrir con la lectura ya hecha no mueve ningún botón y, con la red lenta, comprueba dos
 * toques que no deben hacer nada: a 320×568, en «Mis ajustes», recién empujado por los renglones que llegan; y a 375×568,
 * con la campana abierta antes de que lleguen, el que iba a «Pedir algo más» y cae en el «Cerrar mi cuenta» que sale ahí.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { abrirCampana, abrirMiCuenta, abrirMiMesa, abrirNavegador, ComensalHttp, confirmarMiOrden, contestarAvisos, decir, ESPERA_DE_LA_PAGINA_MS, esperarA, PersonalDeGuion, prepararServidor, secreto, unirseEnPantalla, BARRA } from './comun.mjs';

if (!process.argv[2]) {
  decir('Falta la carpeta: node frontend/scripts/capturas-lo-que-pidio.mjs <carpeta>');
  process.exit(2);
}
const salida = resolve(process.argv[2]);
mkdirSync(salida, { recursive: true });

const FRASE = 'Enséñale esta pantalla a tu mesero para pagar.';
const CONTADOR = /de \d+ listos/;
const TAMANOS = [
  [390, 100],
  [320, 200],
];

const servidor = await prepararServidor();
const navegador = await abrirNavegador();
let capturas = 0;

try {
  const personal = await PersonalDeGuion.entrar(servidor, { aparato: 'Teléfono de las capturas' });
  const delPersonal = async (ruta, cuerpo) => {
    const r = await personal.http.pedir('POST', ruta, cuerpo);
    if (r.estado >= 300) throw new Error(`El personal no pudo (${ruta}): ${r.estado} ${r.datos?.error?.codigo ?? ''}`);
    return r.datos;
  };
  const detalle = async (numero) => (await personal.http.pedir('GET', `/mesas/${(await personal.mesa(numero)).id}`)).datos;
  const atender = async (numero, accion) => {
    const { comandas } = (await personal.http.pedir('GET', '/comandas')).datos;
    for (const c of comandas.filter((c) => c.mesa_numero === numero)) await delPersonal(`/comandas/${c.id}/${accion}`);
  };
  const mesaDe = (numero) => {
    const una = servidor.mesas().find((m) => m.numero === numero);
    return { numero, codigo: secreto(una.codigo, 'codigo') };
  };

  /** Un teléfono sentado en la mesa `numero`, que cuenta sus lecturas de la cuenta. */
  const telefono = async (numero) => {
    const contexto = await navegador.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'es-MX', reducedMotion: 'reduce' });
    const pagina = await contexto.newPage();
    const lecturas = { total: 0, contadas: 0 };
    pagina.on('request', (r) => {
      if (r.method() === 'GET' && new URL(r.url()).pathname === '/api/v1/p/cuenta') lecturas.total += 1;
    });
    const { codigo } = mesaDe(numero);
    const ver = (platillo) => pagina.getByRole('button', { name: `Ver ${platillo}`, exact: true }).first();
    const menu = async () => {
      await pagina.goto(`${servidor.origen}/m/${codigo}/menu`);
      await ver('Guacamole de la casa').waitFor();
    };
    const boton = (name) => pagina.getByRole('button', { name, exact: typeof name === 'string' }).first();
    /** «Mi mesa» o «Mi cuenta», la que esté encima del menú. */
    const encima = pagina.locator('main[data-pagina]');
    await menu();
    const { cifras } = await personal.darEntrada(numero);
    await unirseEnPantalla(pagina, cifras);
    await boton(BARRA).waitFor();
    /** Las tarjetas de «Entró…» tapan el encabezado: se cierran antes de tocar ahí. */
    const sinAvisos = () => contestarAvisos(pagina, { cuantos: 1, plazo: 3000 });
    /** Desde el menú, sin recargar: abrir el platillo, agregarlo y volver. */
    const agregar = async (nombre) => {
      await sinAvisos();
      await ver(nombre).click();
      await boton(/^Agregar · /).click();
      await pagina.getByText('Agregado a tu orden').waitFor();
      await boton('Volver al menú').click();
    };
    const paso = (nombre) => {
      decir(`  lecturas de la cuenta en «${nombre}»: ${lecturas.total - lecturas.contadas}`);
      lecturas.contadas = lecturas.total;
    };
    return { contexto, pagina, menu, boton, encima, agregar, paso };
  };

  /** Espera lo que la pantalla tiene que decir, comprueba lo que no, y la retrata en los dos tamaños. */
  const retratar = async (t, nombre, { hay, no = [], sinRenglonesEn = null }) => {
    const hoja = t.encima;
    for (const texto of hay) await hoja.getByText(texto).first().waitFor({ timeout: 20_000 });
    for (const texto of no) {
      await hoja
        .getByText(texto)
        .first()
        .waitFor({ state: 'detached', timeout: 20_000 })
        .catch(() => {
          throw new Error(`${nombre}: sobra «${texto}»`);
        });
    }
    if (sinRenglonesEn !== null && (await hoja.getByRole('list', { name: `Lo que pediste en la orden ${sinRenglonesEn}` }).count()) > 0) {
      throw new Error(`${nombre}: la orden ${sinRenglonesEn} no debía traer renglones`);
    }
    // Un momento para que lo que llegó se pinte y la cuenta de lecturas del paso esté completa.
    await t.pagina.waitForTimeout(600);
    t.paso(nombre);
    for (const [ancho, letra] of TAMANOS) {
      await t.pagina.setViewportSize({ width: ancho, height: 2600 });
      await t.pagina.evaluate((pct) => document.documentElement.style.setProperty('font-size', `${pct}%`, 'important'), letra);
      await t.pagina.waitForTimeout(400);
      await hoja.screenshot({ path: join(salida, `${nombre}-${ancho}x${letra}.png`) });
      capturas += 1;
    }
    await t.pagina.evaluate(() => document.documentElement.style.removeProperty('font-size'));
    await t.pagina.setViewportSize({ width: 390, height: 844 });
    await t.pagina.waitForTimeout(ESPERA_DE_LA_PAGINA_MS); // «Entró…» se encogió con la letra, y su hueco no atiende
  };

  const miMesa = async (t) => {
    if ((await t.encima.count()) === 0) await abrirMiMesa(t.pagina);
    await t.encima.getByRole('region', { name: 'La mesa', exact: true }).waitFor();
  };

  // ── La mesa 3: dos comensales, tres rondas, lo cancelado y la cuenta que cierra la persona ──────────────────
  const yo = await telefono(3);
  const otro = await ComensalHttp.sentar(servidor, personal, mesaDe(3));
  const platillo = (nombre) => servidor.sql(`select p.id from platillo p join restaurante r on r.id = p.restaurante_id where r.slug = 'la-ceiba' and p.nombre = '${nombre}'`);
  await yo.agregar('Guacamole de la casa');
  await yo.agregar('Chile en nogada');
  await miMesa(yo);
  await retratar(yo, '01-mi-orden-armando', { hay: ['0 de 2 listos', 'Confirmar mi orden'], no: ['Lo que pediste'] });
  await confirmarMiOrden(yo.pagina);
  await retratar(yo, '02-mi-orden-confirmada', { hay: ['1 de 2 listos', 'Cambiar orden'], no: ['Lo que pediste'] });
  await otro.agregar(platillo('Flan de cajeta'));
  await otro.confirmar();
  await retratar(yo, '03-mi-orden-enviada', { hay: ['Tu mesero ya tiene la orden', /^Mi orden$/], no: [CONTADOR, /Flan de cajeta/] });

  // Con la lectura adelantada ya hecha, abrir no mueve nada: la de al abrir se retiene mientras se mide.
  {
    const adelantada = yo.pagina.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/p/cuenta');
    await yo.menu();
    await adelantada;
    let soltar;
    const retenida = new Promise((r) => (soltar = r));
    await yo.pagina.route('**/api/v1/p/cuenta', async (ruta) => {
      await retenida;
      await ruta.continue();
    });
    await miMesa(yo);
    await yo.encima.getByRole('list', { name: 'Lo que pediste en la orden 1' }).waitFor();
    const medir = () =>
      yo.pagina.evaluate(() => {
        const pagina = document.querySelector('main[data-pagina]');
        const botones = [...pagina.querySelectorAll('button')].map((b) => `${b.getAttribute('aria-label') ?? b.textContent.trim()}@${Math.round(b.getBoundingClientRect().top)}`);
        return botones.join(', ');
      });
    const antes = await medir();
    const contestada = yo.pagina.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/p/cuenta');
    soltar();
    await contestada;
    await yo.pagina.waitForTimeout(600);
    const despues = await medir();
    await yo.pagina.unroute('**/api/v1/p/cuenta');
    if (antes !== despues) throw new Error(`Al abrir, la página se movió: ${antes} → ${despues}`);
    decir(`  al abrir con la lectura ya hecha (390×844) nada cambia de sitio: ${antes}`);
    yo.paso('volver a abrir «Mi mesa» (medida)');
  }

  const mio = (await detalle(3)).miembros.flatMap((m) => m.cuenta.partidas).find((p) => p.nombre === 'Guacamole de la casa');
  await delPersonal(`/items/${mio.item_id}/cancelar`, { sesion_id: (await detalle(3)).mesa.sesion_id });
  await retratar(yo, '04-mi-orden-cancelado', { hay: [/cancelado por el personal/, /no se cobra/, /^Mi orden$/] });
  await atender(3, 'atender');
  await retratar(yo, '05-mi-orden-en-la-cocina', { hay: ['Tu comida se está preparando', /^Lo que pediste$/], no: [CONTADOR] });
  await atender(3, 'servir');
  await retratar(yo, '06-mi-orden-entregada', { hay: ['Comida entregada', /^Lo que pediste$/], no: [CONTADOR] });

  await yo.boton('Pedir algo más').click();
  await yo.agregar('Churros');
  await miMesa(yo);
  await retratar(yo, '07-mi-orden-agrego-otra-vez', { hay: ['0 de 2 listos', /^Confirmar/, 'Orden 1'] });
  await confirmarMiOrden(yo.pagina);
  await retratar(yo, '08-mi-orden-ronda-2', { hay: ['Tu mesero ya tiene la orden', 'Churros', 'Orden 1'], no: [CONTADOR] });
  await otro.agregar(platillo('Churros'), 2);
  await otro.confirmar();
  await retratar(yo, '09-mi-orden-ronda-que-no-pedi', { hay: ['Orden 3'], no: [CONTADOR, /2 × Churros/], sinRenglonesEn: 3 });

  await abrirMiCuenta(yo.pagina);
  await yo.encima.getByRole('region', { name: 'Desglose' }).waitFor();
  await yo.pagina.waitForTimeout(ESPERA_DE_LA_PAGINA_MS);
  await yo.encima.getByRole('button', { name: 'Cerrar mi cuenta' }).click();
  await retratar(yo, '10-mi-cuenta-cerrada-por-mi', { hay: ['Cerraste tu cuenta.', FRASE] });
  await yo.encima.getByRole('button', { name: 'Ya pagué' }).click();
  await retratar(yo, '11-mi-cuenta-avise-que-pague', { hay: [/Avisamos a tu mesero que ya pagaste/], no: [FRASE] });
  const d3 = await detalle(3);
  const miembro = d3.miembros.find((m) => m.cuenta.aviso_pagado_en);
  await delPersonal(`/miembros/${miembro.id}/pago/validar`, { sesion_id: d3.mesa.sesion_id });
  await retratar(yo, '12-mi-cuenta-pagada', { hay: [/validó tu pago/], no: [FRASE] });
  await yo.contexto.close();

  // ── La mesa 4: la cuenta que cierra el personal ─────────────────────────────────────────────────────────────
  const solo = await telefono(4);
  await solo.agregar('Guacamole de la casa');
  await miMesa(solo);
  await confirmarMiOrden(solo.pagina);
  await retratar(solo, '13-mi-orden-sola-persona', { hay: ['Tu mesero ya tiene la orden', /^Mi orden$/], no: [CONTADOR] });
  const d4 = await detalle(4);
  await delPersonal(`/miembros/${d4.miembros[0].id}/cuenta/cerrar`, { sesion_id: d4.mesa.sesion_id });
  await retratar(solo, '14-mi-cuenta-cerrada-por-el-personal', { hay: ['Marisol cerró tu cuenta.', FRASE] });
  await solo.contexto.close();

  // ── La mesa 5: un toque apuntado antes de que lleguen los renglones, en un teléfono chico ──────────────────
  const chico = await telefono(5);
  await chico.agregar('Guacamole de la casa');
  await miMesa(chico);
  await confirmarMiOrden(chico.pagina);
  await chico.encima.getByRole('list', { name: 'Lo que pediste en la orden 1' }).waitFor();
  await chico.pagina.setViewportSize({ width: 320, height: 568 });
  // Una red lenta (desde antes de cargar): se abre «Mi mesa» antes de que llegue la lectura adelantada.
  await chico.pagina.route('**/api/v1/p/cuenta', async (ruta) => {
    await new Promise((r) => setTimeout(r, 3000));
    await ruta.continue();
  });
  await chico.menu();
  await miMesa(chico);
  const renglones = chico.encima.getByRole('list', { name: 'Lo que pediste en la orden 1' });
  if ((await renglones.count()) > 0) throw new Error('Los renglones ya estaban: el caso no se reproduce');
  await renglones.waitFor();
  // Lo que llegó empujó «Mis ajustes»: un toque enseguida no abre nada.
  const ajustes = chico.encima.getByRole('button', { name: 'Mis ajustes' });
  await ajustes.scrollIntoViewIfNeeded();
  const caja = await ajustes.boundingBox();
  const punto = { x: Math.round(caja.x + caja.width / 2), y: Math.round(caja.y + caja.height / 2) };
  const debajo = await chico.pagina.evaluate((p) => document.elementFromPoint(p.x, p.y)?.closest('button')?.textContent.trim() ?? '', punto);
  if (debajo !== 'Mis ajustes') throw new Error(`En ${punto.y} hay «${debajo}» y no «Mis ajustes»: el caso no se reproduce`);
  const hoja = chico.pagina.getByRole('dialog');
  await chico.pagina.mouse.click(punto.x, punto.y);
  await chico.pagina.waitForTimeout(1000);
  if ((await hoja.count()) > 0) throw new Error('El toque pegado a los renglones abrió «Mis ajustes»');
  decir(`  320×568: el toque en ${punto.x},${punto.y}, pegado a los renglones que llegan, no abre nada`);
  // El control: pasado el rato, el mismo punto sí la abre.
  await chico.pagina.mouse.click(punto.x, punto.y);
  await chico.pagina.waitForTimeout(1000);
  if ((await hoja.count()) === 0) throw new Error('El control: un segundo después, el mismo toque debía abrir «Mis ajustes»');
  decir('  y un segundo después, el mismo toque abre «Mis ajustes» (el control)');

  // Con la campana: 375 px y no 320, que ahí la frase del pie parte en dos líneas y en ese sitio queda ella, no un botón.
  // La red lenta sigue puesta: la campana se abre antes de que llegue la lectura de la cuenta.
  await chico.pagina.setViewportSize({ width: 375, height: 568 });
  await chico.menu();
  await miMesa(chico);
  const campanaAbierta = await abrirCampana(chico.pagina);
  const pedir = campanaAbierta.getByRole('button', { name: 'Pedir algo más' });
  const cerrar = campanaAbierta.getByRole('button', { name: 'Cerrar mi cuenta' });
  await chico.pagina.waitForTimeout(ESPERA_DE_LA_PAGINA_MS);
  if ((await cerrar.count()) > 0) throw new Error('Los renglones ya estaban: el caso no se reproduce');
  const antes = await pedir.boundingBox();
  await cerrar.waitFor();
  // La hoja crece hacia arriba: «Cerrar mi cuenta» sale donde estaba «Pedir algo más».
  const ahora = await cerrar.boundingBox();
  const [arriba, abajo] = [Math.max(antes.y, ahora.y), Math.min(antes.y + antes.height, ahora.y + ahora.height)];
  if (abajo - arriba < 4) throw new Error(`«Cerrar mi cuenta» (${ahora.y}) no llega a donde estaba «Pedir algo más» (${antes.y}): el caso no se reproduce`);
  const sitio = { x: 160, y: Math.round((arriba + abajo) / 2) };
  const alToque = await chico.pagina.evaluate((p) => document.elementFromPoint(p.x, p.y)?.closest('button')?.textContent.trim() ?? '', sitio);
  if (alToque !== 'Cerrar mi cuenta') throw new Error(`En ${sitio.y} hay «${alToque}» y no «Cerrar mi cuenta»: el caso no se reproduce`);
  const enLaCuenta = () => chico.pagina.evaluate(() => location.pathname.endsWith('/cuenta'));
  await chico.pagina.mouse.click(sitio.x, sitio.y);
  await chico.pagina.waitForTimeout(1000);
  if ((await enLaCuenta()) || (await campanaAbierta.count()) === 0) throw new Error('El toque apuntado a «Pedir algo más» abrió otra cosa');
  decir(`  375×568: el toque en ${sitio.x},${sitio.y}, apuntado a «Pedir algo más» y con «Cerrar mi cuenta» ya debajo, no abre nada`);
  // El control: pasado el rato, el mismo sitio sí abre la cuenta.
  await chico.pagina.mouse.click(sitio.x, sitio.y);
  if (!(await esperarA(enLaCuenta))) throw new Error('El control: un segundo después, el mismo toque debía abrir la cuenta');
  decir('  y un segundo después, el mismo toque abre la cuenta (el control)');
  await chico.contexto.close();

  decir(`${capturas} capturas en ${salida}`);
} finally {
  await navegador.close();
  await servidor.detener();
}
