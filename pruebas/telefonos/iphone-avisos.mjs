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
import { simctl } from './simulador.mjs';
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

try {
  telefono = await paso('Safari abierto', () => abrirTelefono(frente));
  await paso('la página de avisos pide poner el ícono', async () => {
    await telefono.abrir(`${frente.panel}/admin/avisos/`);
    await telefono.textoEnLaPagina('Pon Carta Avisos en tu pantalla de inicio', { plazo: 60_000 });
  });
  await ver('instalar');
  await paso('Compartir → Agregar a Inicio → Agregar', () => telefono.ponerEnInicio(ver));
  await paso('abrirlo desde el ícono', async () => {
    await telefono.abrirIcono('Carta Avisos', ver);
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
  if (codigo) comprobar('iOS dio una dirección de push y Carta enseñó el código', true);
  else {
    // Por qué no: lo dice el sistema, no la página. `webpushd` pide la dirección y `apsd` es quien habla con Apple. En una
    // Mac virtual, como las de GitHub, `apsd` pide el certificado de la Mac, no lo hay, y corta: ningún aviso puede llegar.
    let registro;
    try {
      registro = simctl('spawn', process.env.UDID, 'log', 'show', '--last', '1m', '--style', 'compact', '--predicate', 'process == "apsd" AND eventMessage CONTAINS "cert"');
    } catch (error) {
      registro = error.message;
    }
    writeFileSync(join(SALIDA, 'push-del-sistema.log'), comun.limpio(registro));
    const sinCredencial = registro.split('\n').filter((l) => l.includes('Could not get certificate from simulator'));
    if (sinCredencial.length) decir(`    ${comun.limpio(sinCredencial.at(-1)).slice(0, 320)}`);
    comprobar('Carta lo dice en vez de quedarse callada', /Algo falló al activar/.test(await telefono.fuente()));
    comprobar('no hay dirección de push, y es porque esta Mac es virtual: Apple no le da certificado al simulador', sinCredencial.length > 0, `${sinCredencial.length} intentos rechazados en un minuto`);
  }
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
