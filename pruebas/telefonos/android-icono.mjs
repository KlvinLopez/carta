#!/usr/bin/env node
/**
 * El ícono del personal en un Android (T-4.139): puesto desde `/staff/<slug>` con el menú de Chrome, con qué nombre queda en
 * la pantalla de inicio y qué abre. Lo de Chrome y lo del lanzador se busca en la pantalla del sistema; cada paso deja
 * escrito lo que se veía, porque sus textos cambian con la versión de la imagen.
 *
 * `ROTO=1` es el control: Carta enlaza en la app del personal el manifiesto de la carta. Tiene que salir en rojo.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, esperarA, levantar, SALIDA } from './entorno.mjs';
import { distRoto } from './roto.mjs';
import { abrirTelefono, pasosDe } from './telefono.mjs';

const ROTO = process.env.ROTO === '1';
const MANIFIESTO_DE_LA_CARTA = [/`\/staff\/\$\{[\w$]+\}\/app\.webmanifest`/g, '`/manifest.webmanifest`', 1];
const { frente, apagar } = await levantar({ dist: ROTO ? distRoto([MANIFIESTO_DE_LA_CARTA]) : undefined });
let telefono;
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);
const resultados = [];
const comprobar = (nombre, bien, detalle = '') => {
  resultados.push({ nombre, bien, detalle });
  decir(`  ${bien ? '✓' : '✗'} ${nombre}${detalle ? `: ${detalle}` : ''}`);
};
const STAFF = `/staff/${comun.SLUG}`;
const dice = (n) => n.texto || n.descripcion;
const casa = (patron) => (n) => patron.test(dice(n).trim());
const loQueSeVe = async (cuando) => {
  const textos = (await telefono.pantalla().catch(() => [])).map(dice).filter(Boolean);
  decir(`  ▪ ${cuando}: ${[...new Set(textos)].join(' | ').slice(0, 900)}`);
};
const MENU = /^(More options|Customize and control Google Chrome|Más opciones|Personalizar y controlar Google Chrome)$/i;
const INSTALAR = /^(Install app|Add to Home screen|Instalar app|Instalar aplicación|Agregar a la pantalla principal|Agregar a pantalla principal|Añadir a pantalla de inicio)$/i;
const CONFIRMAR = /^(Install|Add|Instalar|Agregar|Añadir)$/i;
const EN_EL_LANZADOR = /^(Add automatically|Add to home screen|Agregar automáticamente|Añadir automáticamente)$/i;

try {
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));
  await paso('el enlace «Entrada del personal»', async () => {
    await telefono.abrir(`${frente.carta}${STAFF}`);
    if (!(await esperarA(async () => telefono.mirar(() => Boolean(document.querySelector('[aria-label^="Código QR de "]'))).catch(() => false), { plazo: 90_000 }))) throw new Error('No enseña ningún código.');
  });
  decir(`  ▪ la página enlaza: ${await telefono.mirar(() => `en ${location.pathname}: manifiesto ${document.querySelector('link[rel="manifest"]')?.getAttribute('href')}`)}`);
  await esperar(3000);
  await paso('el menú de Chrome', async () => {
    await telefono.tocarEnPantalla((n) => n.id.endsWith(':id/menu_button') || casa(MENU)(n), { que: 'el menú de Chrome' });
    await esperar(1500);
  });
  await foto('menu');
  await loQueSeVe('el menú');
  await paso('instalar o agregar a la pantalla de inicio', async () => {
    const { ancho, alto } = await telefono.medidas();
    for (let vez = 0; vez < 4 && !(await telefono.pantalla()).some(casa(INSTALAR)); vez += 1) {
      await telefono.orden(`input swipe ${Math.round(ancho * 0.6)} ${Math.round(alto * 0.75)} ${Math.round(ancho * 0.6)} ${Math.round(alto * 0.35)} 300`);
      await esperar(1000);
    }
    await telefono.tocarEnPantalla(casa(INSTALAR), { que: '«Instalar app» o «Agregar a la pantalla principal»' });
    await esperar(3000);
  });
  await foto('confirmar');
  await loQueSeVe('lo que pregunta Chrome');
  await paso('confirmar', async () => {
    // Puede pedir elegir «instalar» antes de confirmar, y después el lanzador pregunta por su lado.
    for (let vez = 0; vez < 4; vez += 1) {
      const todo = await telefono.pantalla();
      // En la hoja «Add to home screen» el título dice lo mismo que el botón del lanzador: ahí sólo vale «Install».
      const enLaHoja = todo.some((n) => /^Create shortcut$|^Crear acceso directo$/i.test(dice(n).trim()));
      const uno = enLaHoja ? todo.find(casa(/^(Install|Instalar)$/i)) : (todo.find(casa(CONFIRMAR)) ?? todo.find(casa(EN_EL_LANZADOR)));
      if (!uno) break;
      decir(`  ▪ se toca «${dice(uno)}»`);
      await telefono.tocarEn((uno.x1 + uno.x2) / 2, (uno.y1 + uno.y2) / 2);
      await esperar(4000);
      await loQueSeVe('después');
    }
  });
  await foto('confirmado');
  await esperar(8000);
  decir(`  ▪ accesos fijados: ${(await telefono.orden('dumpsys shortcut')).split('\n').filter((l) => /shortLabel=|intents=|webapp/i.test(l)).map((l) => l.trim().replace(comun.SLUG, '<slug>')).join(' / ').slice(0, 900)}`);
  await paso('la pantalla de inicio', async () => {
    await telefono.orden('input keyevent 3');
    await esperar(2000);
    const { ancho, alto } = await telefono.medidas();
    for (let vez = 0; vez < 3 && !(await telefono.pantalla()).some(casa(/^(Personal|Carta)$/)); vez += 1) {
      await telefono.orden(`input swipe ${Math.round(ancho * 0.85)} ${Math.round(alto * 0.5)} ${Math.round(ancho * 0.15)} ${Math.round(alto * 0.5)} 250`);
      await esperar(1500);
    }
  });
  await foto('inicio');
  await loQueSeVe('la pantalla de inicio');
  const icono = (await telefono.pantalla()).find(casa(/^(Personal|Carta)$/));
  comprobar('el ícono queda en la pantalla de inicio con el nombre «Personal»', icono !== undefined && dice(icono).trim() === 'Personal', icono ? `«${dice(icono).trim()}»` : 'no apareció');
  if (icono) {
    await paso('abrir el ícono', async () => {
      await telefono.orden('am force-stop com.android.chrome'); // para que lo que se abra sea sólo lo del ícono
      await telefono.tocarEn((icono.x1 + icono.x2) / 2, (icono.y1 + icono.y2) / 2);
      await esperar(10_000);
    });
    await foto('desde-el-icono');
    const paginas = await telefono.enCada(() => `${location.pathname} · standalone ${matchMedia('(display-mode: standalone)').matches}`);
    decir(`  ▪ páginas abiertas desde el ícono: ${paginas.join(' / ').replace(comun.SLUG, '<slug>')}`);
    comprobar('el ícono abre la entrada del personal, sin la barra de Chrome', paginas.includes(`${STAFF} · standalone true`), paginas.join(' / ').replace(comun.SLUG, '<slug>'));
  }
} catch (error) {
  comprobar('el guion llegó al final', false, error.message);
  decir(error.stack);
  if (telefono) await foto('fallo').catch(() => undefined);
} finally {
  writeFileSync(join(SALIDA, 'android-icono.json'), comun.limpio(JSON.stringify({ roto: ROTO, resultados, pasos }, null, 1)));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}
const mal = resultados.filter((r) => !r.bien);
decir(`\n${resultados.length - mal.length} de ${resultados.length} comprobaciones bien.`);
process.exit(mal.length ? 1 : 0);
