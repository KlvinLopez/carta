#!/usr/bin/env node
/**
 * Deslizar una hoja abierta en el iPhone (T-4.100): con «Mi orden» a la vista, ¿el dedo mueve la hoja o el menú de atrás?
 * Se empieza el gesto en cinco sitios: el centro de la hoja, su título, su borde de abajo, el centro cuando ya llegó al
 * final y el fondo oscuro. Cada vez con la hoja recién abierta, y se mide cuánto se movió cada cosa.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, levantar, SALIDA } from './entorno.mjs';
import { abrirTelefono, escanear, pasosDe, unirseConElQr } from './telefono.mjs';

const VUELTAS = Number(process.env.VUELTAS ?? '5');
const PLATILLO = 'Guacamole de la casa';
const CERRAR = 'type == "XCUIElementTypeButton" AND label == "Cerrar mi orden"';
const { frente, servidor, apagar } = await levantar();
let telefono;
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);
const resultados = [];
const comprobar = (nombre, bien, detalle = '') => {
  resultados.push({ nombre, bien, detalle });
  decir(`  ${bien ? '✓' : '✗'} ${nombre}${detalle ? `: ${detalle}` : ''}`);
};
const mide = () =>
  telefono.mirar(() => {
    const dialogo = document.querySelector('[role="dialog"]');
    const contenido = [...dialogo.querySelectorAll('*')].find((e) => getComputedStyle(e).overflowY === 'auto');
    const caja = (e) => (({ top, bottom }) => ({ top, bottom }))(e.getBoundingClientRect());
    return {
      hoja: contenido.scrollTop,
      sobra: contenido.scrollHeight - contenido.clientHeight,
      menu: window.scrollY,
      ventana: innerHeight,
      dialogo: caja(dialogo),
      contenido: caja(contenido),
      cerrar: caja([...dialogo.querySelectorAll('button')].find((e) => e.getAttribute('aria-label') === 'Cerrar mi orden')),
    };
  });
/** Dónde empieza el dedo, en la página, según lo medido. */
const SITIOS = {
  'el centro de la hoja': (m) => (m.contenido.top + m.contenido.bottom) / 2 + 80,
  'el título': (m) => (m.cerrar.top + m.cerrar.bottom) / 2,
  'el borde de abajo de la hoja': (m) => m.contenido.bottom + 14,
  'el centro, con la hoja ya en el final': (m) => (m.contenido.top + m.contenido.bottom) / 2 + 80,
  'el fondo oscuro': (m) => m.dialogo.top - 20,
};
const medidas = [];
try {
  const mesero = await comun.PersonalDeGuion.entrar(servidor);
  const mesa = servidor.mesas()[0];
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));
  await paso('escanear la mesa', () => escanear(telefono, `${frente.carta}/m/${mesa.codigo}`, mesa.numero));
  await paso('unirse con el QR que enseña el mesero', async () => unirseConElQr(telefono, `${frente.carta}${(await mesero.darEntrada(mesa.numero)).rutaLlave}`));
  await paso('agregar un platillo', async () => {
    await telefono.tocar({ boton: `Ver ${PLATILLO}` });
    await telefono.tocar({ empieza: 'Agregar a mi orden' });
    await telefono.textoEnLaPagina('Agregado a tu orden');
    await telefono.tocar({ boton: 'Volver al menú' });
  });
  for (const [sitio, donde] of Object.entries(SITIOS)) {
    decir(`▶ El dedo empieza en ${sitio}`);
    const suyas = [];
    for (let vez = 1; vez <= VUELTAS; vez += 1) {
      await telefono.mirar(() => window.scrollTo(0, 0));
      await telefono.tocar({ empieza: 'Mi orden' });
      await esperar(1200);
      if (sitio.includes('final')) {
        await telefono.mirar(() => {
          const c = [...document.querySelectorAll('[role="dialog"] *')].find((e) => getComputedStyle(e).overflowY === 'auto');
          c.scrollTop = c.scrollHeight;
        });
        await esperar(500);
      }
      const antes = await mide();
      const a = await telefono.aPantalla({ boton: 'Cerrar mi orden' }, antes.cerrar.top);
      const y = a(donde(antes));
      await telefono.deslizar(y, Math.max(80, y - 220));
      await esperar(1200);
      const despues = await mide();
      const movio = { hoja: Math.round(despues.hoja - antes.hoja), menu: Math.round(despues.menu - antes.menu) };
      if (vez === 1 || movio.menu) await foto(`dedo-en-${sitio.replace(/\W+/g, '-')}-${vez}`);
      suyas.push(movio);
      medidas.push({ sitio, vez, y, antes, despues, movio });
      decir(`    ${vez}: la hoja se movió ${movio.hoja} (le sobraban ${Math.round(antes.sobra - antes.hoja)}) y el menú de atrás, ${movio.menu}`);
      await telefono.tocarBarra(CERRAR);
      await esperar(900);
    }
    const quietas = suyas.filter((m) => m.menu === 0).length;
    comprobar(`el dedo empieza en ${sitio}: el menú de atrás no se mueve`, quietas === suyas.length, `${quietas} de ${suyas.length}${quietas < suyas.length ? ` (se movió ${suyas.map((m) => m.menu).join(', ')})` : ''}`);
    if (sitio === 'el centro de la hoja') comprobar('y la hoja sí', suyas.every((m) => m.hoja > 0), `${suyas.filter((m) => m.hoja > 0).length} de ${suyas.length}`);
  }
} catch (error) {
  comprobar('el guion llegó al final', false, error.message);
  decir(error.stack);
  await foto('fallo').catch(() => undefined);
} finally {
  writeFileSync(join(SALIDA, 'hoja.json'), comun.limpio(JSON.stringify({ telefono: 'iPhone', resultados, medidas, pasos }, null, 1)));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}
const mal = resultados.filter((r) => !r.bien);
decir(`\n${resultados.length - mal.length} de ${resultados.length} comprobaciones bien.`);
process.exit(mal.length ? 1 : 0);
