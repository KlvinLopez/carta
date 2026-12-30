#!/usr/bin/env node
/**
 * El iPhone como aparato del personal (T-4.100; P1 parte D): el enlace en Safari, el ícono en la pantalla de inicio, qué
 * pasa al abrir Carta desde ahí (si entra directo o pide otro código), la baja con la sesión abierta y «Usar este teléfono»
 * desde el panel en el mismo iPhone. Lo que iOS decide (si el ícono comparte la sesión de Safari) se anota, no se supone.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, esperarA, levantar, SALIDA, secreto } from './entorno.mjs';
import { entrarAlPanel } from './duena.mjs';
import { abrirTelefono, EN_IPHONE, pasosDe } from './telefono.mjs';
import { Vigia } from './vigia.mjs';

const { frente, servidor, duena, apagar } = await levantar({ duena: true });
let telefono;
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);
const resultados = [];
const comprobar = (nombre, bien, detalle = '') => {
  resultados.push({ nombre, bien, detalle });
  decir(`  ${bien ? '✓' : '✗'} ${nombre}${detalle ? `: ${detalle}` : ''}`);
};
/** Lo que ya se sabe roto y qué tarea lo arregla: se ve en cada corrida y no la pone en rojo. Cuando pase, se quita de aquí. */
const CONOCIDOS = {};
// Temporal (T-4.139): el control que dice si iOS toma el manifiesto del HTML que llegó o el que pone el JavaScript.
const EN_EL_HTML = (process.env.PASOS ?? '').includes('manifiesto-en-el-html');
const ICONO = EN_EL_HTML ? 'Personal' : 'Carta';
if (EN_EL_HTML) {
  const html = readFileSync(join(servidor.dist, 'index.html'), 'utf8')
    .replace('href="/manifest.webmanifest"', `href="/staff/${comun.SLUG}/app.webmanifest"`)
    .replace('name="apple-mobile-web-app-title" content="Carta"', 'name="apple-mobile-web-app-title" content="Personal"');
  if (!html.includes('app.webmanifest') || !html.includes('content="Personal"')) throw new Error('No pude poner el manifiesto del personal en el HTML.');
  frente.paginas.set(`/staff/${comun.SLUG}`, html);
}
let n = 0;
const ver = async (nombre) => {
  await foto(nombre);
  if (EN_IPHONE) writeFileSync(join(SALIDA, `arbol-${String((n += 1)).padStart(2, '0')}-${nombre}.xml`), comun.limpio(await telefono.fuente().catch((e) => e.message)));
};
const NOMBRES = { boton: 'Entrar como Marisol' };
const CODIGO = 'Código QR de ';
/** El código que se ve. Desde el ícono la app es otra ventana de iOS: ahí se lee lo que la pantalla le dice a VoiceOver. */
const pide = async () => {
  const enLaPagina = await telefono.mirar(() => document.querySelector('[aria-label^="Código QR de "]')?.getAttribute('aria-label') ?? '').catch(() => '');
  const texto = enLaPagina || (EN_IPHONE ? await telefono.fuente().catch(() => '') : '');
  return /Código QR de ([2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4})/.exec(texto)?.[1] ?? null;
};
/** Un cronómetro para «la pantalla dice X»: dentro de la página si se puede; si no, preguntándole a la pantalla. */
async function cronometro() {
  const vigia = await new Vigia(telefono).mirar().catch(() => null);
  return async (texto, seVe, desde) => {
    // Se espera de más: el reloj es el de la página, y una máquina ahogada tarda en contestar, no en pintar.
    if (vigia) return vigia.tardo(texto, desde, { plazo: 60_000 });
    return (await esperarA(seVe, { plazo: 60_000 })) ? Date.now() - desde : null;
  };
}
async function aprobar(nombre) {
  let codigo = null;
  await esperarA(async () => Boolean((codigo = await pide())), { plazo: 60_000 });
  if (!codigo) throw new Error('No enseña ningún código.');
  const tardo = await cronometro();
  const aparato = await servidor.aprobarAparato(secreto(codigo, 'codigo-de-aparato'), nombre);
  return { aparato, tardo: await tardo('Entrar como Marisol', () => telefono.hay(NOMBRES), Date.now()) };
}
async function entrarConPin() {
  await telefono.tocar(NOMBRES);
  for (const d of comun.PIN_DESARROLLO) await telefono.tocar({ boton: d });
  await telefono.tocar({ boton: 'Entrar' });
  await telefono.buscar({ empieza: 'Mesa 1, ' });
}

try {
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));
  await paso('el enlace «Entrada del personal» enseña un código', async () => {
    await telefono.abrir(`${frente.carta}/staff/${comun.SLUG}`);
    if (!(await esperarA(async () => Boolean(await pide()), { plazo: 60_000 }))) throw new Error('No enseña ningún código.');
    await telefono.cerrarConsejo?.();
  });
  comprobar('sin autorizar se ve un código con su QR y ningún nombre', !(await telefono.hay(NOMBRES)));
  const puesto = await telefono.mirar(() => `manifiesto ${document.querySelector('link[rel="manifest"]')?.getAttribute('href')}, nombre «${document.querySelector('meta[name="apple-mobile-web-app-title"]')?.getAttribute('content')}»`);
  decir(`  ▪ la página, antes de «Agregar a Inicio», enlaza: ${puesto}`);
  if (EN_IPHONE) {
    await paso('Compartir → Agregar a Inicio → Agregar', () => telefono.ponerEnInicio(ver));
    await telefono.volverASafari();
  }

  const enSafari = await paso('aprobarlo pasa solo a los nombres', () => aprobar('iPhone de prueba'));
  comprobar('en 10 segundos o menos', enSafari.tardo !== null && enSafari.tardo <= 10_000, `${enSafari.tardo} ms`);
  if (EN_IPHONE) {
    await paso('abrir Carta desde el ícono', () => telefono.abrirIcono(ICONO, ver));
    await esperar(4000);
    await ver('desde-el-icono');
    const que = (await telefono.hay(NOMBRES)) ? 'entra directo a los nombres' : (await pide()) ? 'pide otro código' : `otra cosa: ${(await telefono.mirar(() => document.body.innerText).catch((e) => e.message)).replace(/\s+/g, ' ').slice(0, 160)}`;
    decir(`  ▪ desde el ícono, ${que}`);
    comprobar('el ícono abre la entrada del personal', !que.startsWith('otra'), que);
    if (que === 'pide otro código') await paso('aprobar también el del ícono', () => aprobar('iPhone de prueba, el ícono'));
    if (que.startsWith('otra')) await telefono.abrir(`${frente.carta}/staff/${comun.SLUG}`);
  }
  await paso('entrar con el PIN', entrarConPin);
  await foto('dentro');

  const tardo = await cronometro();
  const activos = servidor.sql(`select string_agg(id::text, ' ') from aparato_personal where activo`).split(' ');
  const rid = servidor.sql(`select id from restaurante where slug = '${comun.SLUG}'`);
  const en = Date.now();
  for (const id of activos) {
    const { estado } = await duena('POST', `/restaurantes/${rid}/aparatos/${id}/baja`);
    if (estado !== 204) throw new Error(`La baja del aparato respondió HTTP ${estado}`);
  }
  const fuera = await tardo(CODIGO, async () => Boolean(await pide()), en);
  comprobar('dado de baja con la sesión abierta, vuelve solo a la pantalla del código', fuera !== null, `${fuera} ms`);
  await foto('dado-de-baja');

  await paso('el panel en el mismo teléfono', () => entrarAlPanel(telefono, frente));
  await paso('Personal → Usar este teléfono → Sí, usarlo', async () => {
    await telefono.abrir(`${frente.panel}/admin/personal`);
    await telefono.tocar({ boton: 'Usar este teléfono' }, { plazo: 40_000 });
    await telefono.buscar({ boton: 'Sí, usarlo' }, { plazo: 40_000 });
    await esperar(1500); // el botón no contesta a un toque pegado a su aparición
    await foto('usar-este-telefono');
    await telefono.tocar({ boton: 'Sí, usarlo' });
    await telefono.buscar(NOMBRES, { plazo: 30_000 });
  });
  comprobar('«Usar este teléfono» lleva a los nombres sin escribir ningún código', servidor.sql('select count(*) from aparato_personal where activo') === '1');
  await foto('sin-codigo');
  if (EN_IPHONE) {
    await paso('abrir otra vez el ícono', () => telefono.abrirIcono(ICONO, ver));
    await esperar(4000);
    const que = (await telefono.hay(NOMBRES)) ? 'entra directo a los nombres' : (await pide()) ? 'pide su propio código' : 'otra cosa';
    decir(`  ▪ tras «Usar este teléfono» en Safari, el ícono ${que}`);
    await ver('icono-despues');
  }
} catch (error) {
  comprobar('el guion llegó al final', false, error.message);
  decir(error.stack);
  if (telefono) await ver('fallo').catch(() => undefined);
} finally {
  writeFileSync(join(SALIDA, 'iphone-personal.json'), comun.limpio(JSON.stringify({ resultados, pasos }, null, 1)));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}
const mal = resultados.filter((r) => !r.bien);
const nuevos = mal.filter((r) => !CONOCIDOS[r.nombre]);
decir(`\n${resultados.length - mal.length} de ${resultados.length} comprobaciones bien.`);
for (const [nombre, tarea] of Object.entries(CONOCIDOS)) {
  const r = resultados.find((x) => x.nombre === nombre);
  if (r) decir(r.bien ? `«${nombre}» ya pasa: quítalo de CONOCIDOS.` : `«${nombre}» ya se sabía: lo arregla ${tarea}.`);
}
process.exit(nuevos.length ? 1 : 0);
