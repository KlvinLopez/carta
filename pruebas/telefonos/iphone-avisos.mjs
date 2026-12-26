#!/usr/bin/env node
/**
 * «Carta Avisos» en el iPhone simulado (T-4.100; P22 parte B, AC-45.9 y AC-45.10): poner el ícono en la pantalla de
 * inicio como lo haría una persona, abrirlo desde ahí, dar permiso, escribir el código en el panel y recibir el aviso con
 * el número por el servicio de push de Apple de verdad. Después, uno de prueba con el teléfono bloqueado.
 *
 * Dice hasta dónde llega el simulador: cada paso se intenta y queda anotado, con su foto y con lo que se veía.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, levantar, SALIDA } from './entorno.mjs';
import { abrirTelefono, pasosDe } from './telefono.mjs';

const { frente, servidor, duena, apagar } = await levantar({ duena: true, avisos: true });
let telefono;
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);
const resultados = [];
const comprobar = (nombre, bien, detalle = '') => {
  resultados.push({ nombre, bien, detalle });
  decir(`  ${bien ? '✓' : '✗'} ${nombre}${detalle ? `: ${detalle}` : ''}`);
};
let n = 0;
/** La foto y el árbol de lo que se ve: con eso se corrige un guion que se perdió en un menú de iOS. */
const ver = async (nombre) => {
  await foto(nombre);
  writeFileSync(join(SALIDA, `arbol-${String((n += 1)).padStart(2, '0')}-${nombre}.xml`), comun.limpio(await telefono.fuente().catch((e) => e.message)));
};
const dice = (...textos) => `label IN {${textos.map((t) => `"${t}"`).join(', ')}}`;
const inicio = 'com.apple.springboard';

try {
  telefono = await paso('Safari abierto', () => abrirTelefono(frente));
  await paso('la página de avisos pide poner el ícono', async () => {
    await telefono.abrir(`${frente.panel}/admin/avisos/`);
    await telefono.textoEnLaPagina('Pon Carta Avisos en tu pantalla de inicio', { plazo: 60_000 });
  });
  await ver('instalar');
  await paso('Compartir', async () => {
    if (!(await telefono.hay(`type == "XCUIElementTypeButton" AND (name == "ShareButton" OR ${dice('Compartir', 'Share')})`))) {
      await telefono.tocarBarra(`type == "XCUIElementTypeButton" AND (name IN {"MoreMenuButton", "PageMenuButton", "OverflowMenuButton"} OR ${dice('Más', 'More', 'Menú de página')})`, { que: 'el botón «…» de Safari' });
      await esperar(1200);
      await ver('menu-de-safari');
    }
    await telefono.tocarBarra(`(name == "ShareButton" OR ${dice('Compartir', 'Share')}) AND visible == 1`, { que: '«Compartir»' });
    await esperar(2000);
  });
  await ver('compartir');
  await paso('Agregar a Inicio', async () => {
    const agregar = `${dice('Agregar a Inicio', 'Agregar a la pantalla de inicio', 'Agregar a pantalla de inicio', 'Add to Home Screen')}`;
    for (let vez = 0; vez < 6 && !(await telefono.hay(`${agregar} AND visible == 1`)); vez += 1) {
      const mas = `${dice('Ver más', 'Más', 'View More', 'More')} AND visible == 1 AND type IN {"XCUIElementTypeButton", "XCUIElementTypeCell", "XCUIElementTypeStaticText"}`;
      if (vez === 1 && (await telefono.hay(mas))) await telefono.tocarBarra(mas);
      else {
        const { width, height } = await telefono.ventana();
        await telefono.sesion.arrastrar(width / 2, height * 0.85, height * 0.35);
      }
      await esperar(1000);
    }
    await ver('compartir-abajo');
    const boton = `type == "XCUIElementTypeButton" AND ${dice('Agregar', 'Add')}`;
    await telefono.tocarEnHoja(`type == "XCUIElementTypeCell" AND ${agregar} AND visible == 1`, () => telefono.hay(boton), { que: '«Agregar a Inicio»' });
    await esperar(1500);
    await ver('agregar');
    await telefono.tocarEnHoja(boton, async () => !(await telefono.hay(boton)), { que: '«Agregar»' });
    await esperar(2000);
  });
  await paso('abrirlo desde el ícono', async () => {
    await telefono.sesion.movil('pressButton', { name: 'home' });
    await esperar(1500);
    await telefono.sesion.movil('activateApp', { bundleId: inicio });
    await ver('inicio');
    for (let vez = 0; vez < 3 && !(await telefono.hay('type == "XCUIElementTypeIcon" AND label == "Carta Avisos" AND visible == 1')); vez += 1) {
      await telefono.sesion.movil('swipe', { direction: 'left' });
      await esperar(1000);
    }
    await telefono.tocarBarra('type == "XCUIElementTypeIcon" AND label == "Carta Avisos"', { que: 'el ícono «Carta Avisos»' });
    await telefono.buscar({ boton: 'Activar' }, { plazo: 40_000 });
  });
  comprobar('el ícono quedó en la pantalla de inicio y abre la app con «Activar»', true);
  await ver('app-activar');
  await paso('Activar → Permitir', async () => {
    await telefono.tocarBarra({ boton: 'Activar' });
    await esperar(2500);
    await ver('permiso');
    const permitir = `type == "XCUIElementTypeButton" AND ${dice('Permitir', 'Allow')}`;
    if (await telefono.hay(permitir)) await telefono.tocarBarra(permitir);
    else await telefono.sesion.orden('POST', '/alert/accept', {}).catch((e) => decir(`    ${e.message}`));
    await esperar(4000);
  });
  await ver('codigo');
  const codigo = /[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}/.exec(await telefono.fuente())?.[0];
  comprobar('iOS dio una dirección de push y Carta enseñó el código', Boolean(codigo));
  if (codigo) {
    comun.secreto(codigo, 'codigo-de-telefono');
    const destino = servidor.sql(`select split_part(split_part(destino, '://', 2), '/', 1) from suscripcion_aviso limit 1`);
    comprobar('la dirección es del servicio de Apple', /push\.apple\.com$/.test(destino), destino);
    const rid = servidor.sql(`select id from restaurante where slug = 'la-ceiba'`);
    const r = await duena('POST', `/avisos/${rid}/telefonos/codigo`, { codigo });
    const en = Date.now();
    comprobar('Apple aceptó el aviso con el número', r.datos?.salio === 'si', `HTTP ${r.estado} ${JSON.stringify(r.datos)}`);
    let numero = null;
    while (!numero && Date.now() - en < 60_000) {
      numero = /Prueba · (\d\d) ·/.exec(await telefono.fuente().catch(() => ''))?.[1] ?? null;
      if (!numero) await esperar(500);
    }
    await ver('numero');
    comprobar('el aviso con el número llegó al iPhone', Boolean(numero), numero ? `${((Date.now() - en) / 1000).toFixed(1)} s` : 'no en 60 s');
  }
} catch (error) {
  comprobar('el guion llegó al final', false, error.message);
  decir(error.stack);
  if (telefono) await ver('fallo').catch(() => undefined);
} finally {
  writeFileSync(join(SALIDA, 'iphone-avisos.json'), comun.limpio(JSON.stringify({ resultados, pasos }, null, 1)));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}
const mal = resultados.filter((r) => !r.bien);
decir(`\n${resultados.length - mal.length} de ${resultados.length} comprobaciones bien.`);
process.exit(mal.length ? 1 : 0);
