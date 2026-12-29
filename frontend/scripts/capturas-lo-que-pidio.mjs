#!/usr/bin/env node
/**
 * Capturas de T-4.131: «Mi orden» en cada fase y «Mi cuenta» cerrada por la persona y por el personal, contra uvicorn con dos
 * workers, base nueva y la semilla.
 *
 *   npm --prefix frontend ci && npm --prefix frontend run build
 *   node frontend/scripts/capturas-lo-que-pidio.mjs <carpeta>
 *
 * Cada captura espera antes lo que dice su nombre y falla si no está (o si está lo que no debe). Salen dos por pantalla: a
 * 390 px con la letra al 100 % y a 320 px al 200 %, de la hoja entera. Además dice cuántas lecturas de la cuenta hizo el
 * teléfono en cada paso, comprueba que abrir con la lectura ya hecha no mueve ningún botón y, a 320×568 y con la red lenta,
 * comprueba contra la base que un toque apuntado antes de que lleguen los renglones no llama al mesero.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { abrirNavegador, ComensalHttp, decir, PersonalDeGuion, prepararServidor, secreto, unirseEnPantalla } from './comun.mjs';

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
    const hoja = pagina.getByRole('dialog');
    await menu();
    const { cifras } = await personal.darEntrada(numero);
    await unirseEnPantalla(pagina, cifras);
    await boton(/^Mi orden/).waitFor();
    /** Las tarjetas de «Entró…» tapan el encabezado: se cierran antes de tocar ahí. */
    const sinAvisos = async () => {
      const avisos = pagina.getByRole('region', { name: 'Avisos de la mesa' }).getByRole('button', { name: /^(Está bien|Entendido)$/ });
      await avisos.first().waitFor({ timeout: 3000 }).catch(() => {});
      while ((await avisos.count()) > 0) await avisos.first().click();
    };
    /** Desde el menú, sin recargar: abrir el platillo, agregarlo y volver. */
    const agregar = async (nombre) => {
      await sinAvisos();
      await ver(nombre).click();
      await boton(/^Agregar a mi orden/).click();
      await pagina.getByText('Agregado a tu orden').waitFor();
      await boton('Volver al menú').click();
    };
    const paso = (nombre) => {
      decir(`  lecturas de la cuenta en «${nombre}»: ${lecturas.total - lecturas.contadas}`);
      lecturas.contadas = lecturas.total;
    };
    return { contexto, pagina, menu, boton, hoja, agregar, paso };
  };

  /** Espera lo que la pantalla tiene que decir, comprueba lo que no, y la retrata en los dos tamaños. */
  const retratar = async (t, nombre, { hay, no = [], sinRenglonesEn = null }) => {
    const hoja = t.hoja.last();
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
    if (sinRenglonesEn !== null && (await hoja.getByRole('list', { name: `Lo que pediste en la ronda ${sinRenglonesEn}` }).count()) > 0) {
      throw new Error(`${nombre}: la ronda ${sinRenglonesEn} no debía traer renglones`);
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
  };

  const miOrden = async (t) => {
    if ((await t.hoja.count()) === 0) await t.boton(/^Mi orden/).click();
    await t.hoja.getByRole('region', { name: 'La mesa', exact: true }).waitFor();
  };

  // ── La mesa 3: dos comensales, tres rondas, lo cancelado y la cuenta que cierra la persona ──────────────────
  const yo = await telefono(3);
  const otro = await ComensalHttp.sentar(servidor, personal, mesaDe(3));
  const platillo = (nombre) => servidor.sql(`select p.id from platillo p join restaurante r on r.id = p.restaurante_id where r.slug = 'la-ceiba' and p.nombre = '${nombre}'`);
  await yo.agregar('Guacamole de la casa');
  await yo.agregar('Chile en nogada');
  await miOrden(yo);
  await retratar(yo, '01-mi-orden-armando', { hay: ['0 de 2 listos', 'Confirmar mi orden'], no: ['Lo tuyo'] });
  await yo.boton('Confirmar mi orden').click();
  await retratar(yo, '02-mi-orden-confirmada', { hay: ['1 de 2 listos', 'Deshacer confirmación'], no: ['Lo tuyo'] });
  await otro.agregar(platillo('Flan de cajeta'));
  await otro.confirmar();
  await retratar(yo, '03-mi-orden-enviada', { hay: ['Ronda 1:', 'Enviada al mesero', 'Lo tuyo'], no: [CONTADOR, /Flan de cajeta/] });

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
    await miOrden(yo);
    await yo.hoja.getByText('Lo tuyo').waitFor();
    await yo.pagina.waitForTimeout(600); // la hoja termina de subir
    const medir = () =>
      yo.pagina.evaluate(() => {
        const hoja = document.querySelector('[role="dialog"]');
        const botones = [...hoja.querySelectorAll('button')].map((b) => `${b.textContent.trim()}@${Math.round(b.getBoundingClientRect().top)}`);
        return `${Math.round(hoja.getBoundingClientRect().height)} px: ${botones.join(', ')}`;
      });
    const antes = await medir();
    const contestada = yo.pagina.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/p/cuenta');
    soltar();
    await contestada;
    await yo.pagina.waitForTimeout(600);
    const despues = await medir();
    await yo.pagina.unroute('**/api/v1/p/cuenta');
    if (antes !== despues) throw new Error(`Al abrir, la hoja se movió: ${antes} → ${despues}`);
    decir(`  al abrir con la lectura ya hecha (390×844) nada cambia de sitio: ${antes}`);
    yo.paso('volver a abrir «Mi orden» (medida)');
  }

  const mio = (await detalle(3)).miembros.flatMap((m) => m.cuenta.partidas).find((p) => p.nombre === 'Guacamole de la casa');
  await delPersonal(`/items/${mio.item_id}/cancelar`, { sesion_id: (await detalle(3)).mesa.sesion_id });
  await retratar(yo, '04-mi-orden-cancelado', { hay: [/cancelado por el personal/, 'no se cobra', 'Lo tuyo'] });
  await atender(3, 'atender');
  await retratar(yo, '05-mi-orden-en-preparacion', { hay: ['En preparación', 'Lo tuyo'], no: [CONTADOR] });
  await atender(3, 'servir');
  await retratar(yo, '06-mi-orden-servida', { hay: ['Servida', 'Lo tuyo'], no: [CONTADOR] });

  await yo.boton('Pedir otra vez').click();
  await yo.agregar('Churros');
  await miOrden(yo);
  await retratar(yo, '07-mi-orden-agrego-otra-vez', { hay: ['0 de 2 listos', 'Confirmar mi orden', 'Lo tuyo'] });
  await yo.boton('Confirmar mi orden').click();
  await retratar(yo, '08-mi-orden-ronda-2', { hay: ['Ronda 2:', /1 × Churros/], no: [CONTADOR] });
  await otro.agregar(platillo('Churros'), 2);
  await otro.confirmar();
  await retratar(yo, '09-mi-orden-ronda-que-no-pedi', { hay: ['Ronda 3:'], no: [CONTADOR, /2 × Churros/], sinRenglonesEn: 3 });

  await yo.boton('Cerrar mi cuenta').click();
  await yo.hoja.getByRole('region', { name: 'Desglose' }).waitFor();
  await yo.hoja.getByRole('button', { name: 'Cerrar mi cuenta' }).click();
  await retratar(yo, '10-mi-cuenta-cerrada-por-mi', { hay: ['Cerraste tu cuenta.', FRASE] });
  await yo.hoja.getByRole('button', { name: 'Ya pagué' }).click();
  await retratar(yo, '11-mi-cuenta-avise-que-pague', { hay: [/Avisamos a tu mesero que ya pagaste/], no: [FRASE] });
  const d3 = await detalle(3);
  const miembro = d3.miembros.find((m) => m.cuenta.aviso_pagado_en);
  await delPersonal(`/miembros/${miembro.id}/pago/validar`, { sesion_id: d3.mesa.sesion_id });
  await retratar(yo, '12-mi-cuenta-pagada', { hay: [/validó tu pago/], no: [FRASE] });
  await yo.contexto.close();

  // ── La mesa 4: la cuenta que cierra el personal ─────────────────────────────────────────────────────────────
  const solo = await telefono(4);
  await solo.agregar('Guacamole de la casa');
  await miOrden(solo);
  await solo.boton('Confirmar mi orden').click();
  await retratar(solo, '13-mi-orden-sola-persona', { hay: ['Ronda 1:', 'Lo tuyo'], no: [CONTADOR] });
  const d4 = await detalle(4);
  await delPersonal(`/miembros/${d4.miembros[0].id}/cuenta/cerrar`, { sesion_id: d4.mesa.sesion_id });
  await retratar(solo, '14-mi-cuenta-cerrada-por-el-personal', { hay: ['Marisol cerró tu cuenta.', FRASE] });
  await solo.contexto.close();

  // ── La mesa 5: un toque apuntado antes de que lleguen los renglones, en un teléfono chico ──────────────────
  const chico = await telefono(5);
  await chico.agregar('Guacamole de la casa');
  await miOrden(chico);
  await chico.boton('Confirmar mi orden').click();
  await chico.hoja.getByText('Lo tuyo').waitFor();
  await chico.pagina.setViewportSize({ width: 320, height: 568 });
  // Una red lenta (desde antes de cargar): se abre «Mi orden» antes de que llegue la lectura adelantada.
  await chico.pagina.route('**/api/v1/p/cuenta', async (ruta) => {
    await new Promise((r) => setTimeout(r, 3000));
    await ruta.continue();
  });
  await chico.menu();
  await miOrden(chico);
  const apuntado = chico.hoja.getByRole('button', { name: 'Agregar a alguien', exact: true });
  await apuntado.waitFor();
  await chico.pagina.waitForTimeout(600); // la hoja ya se asentó y los renglones siguen en camino
  if ((await chico.hoja.getByText('Lo tuyo').count()) > 0) throw new Error('Los renglones ya estaban: el caso no se reproduce');
  const caja = await apuntado.boundingBox();
  const punto = { x: Math.round(caja.x + caja.width / 2), y: Math.round(caja.y + caja.height / 2) };
  if (punto.y >= 568) throw new Error(`«Agregar a alguien» no está a la vista (y=${punto.y}): el caso no se reproduce`);
  const debajo = () => chico.pagina.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.textContent.trim() ?? '', punto);
  const llamadas = () => String(servidor.sql('select count(*) from llamada_mesero')).trim();
  await chico.hoja.getByText('Lo tuyo').waitFor();
  const ahora = await debajo();
  if (ahora !== 'Llamar al mesero') throw new Error(`En ${punto.x},${punto.y} hay «${ahora}» y no «Llamar al mesero»: el caso no se reproduce`);
  await chico.pagina.mouse.click(punto.x, punto.y);
  await chico.pagina.waitForTimeout(1000);
  if (llamadas() !== '0' || (await chico.hoja.count()) !== 1) throw new Error(`El toque apuntado a «Agregar a alguien» hizo algo: ${llamadas()} llamadas`);
  decir(`  320×568: el toque en ${punto.x},${punto.y}, apuntado a «Agregar a alguien» y con «Llamar al mesero» ya debajo: 0 llamadas`);
  // El control: pasado el rato, el mismo punto sí llama.
  await chico.pagina.mouse.click(punto.x, punto.y);
  await chico.hoja.getByRole('button', { name: /Llamar al mesero|Mesero avisado|en camino/ }).first().waitFor();
  await chico.pagina.waitForTimeout(1500);
  if (llamadas() !== '1') throw new Error(`El control: un segundo después, el mismo toque debía llamar (${llamadas()})`);
  decir('  y un segundo después, el mismo toque: 1 llamada (el control)');
  await chico.contexto.close();

  decir(`${capturas} capturas en ${salida}`);
} finally {
  await navegador.close();
  await servidor.detener();
}
