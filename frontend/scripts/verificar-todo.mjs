#!/usr/bin/env node
/**
 * Los siete `verificar-*` a la vez: los trabajos «Guiones de Chromium» y «Guiones de WebKit» de la CI, y vale igual en
 * local.
 *
 *   node frontend/scripts/verificar-todo.mjs               # con lo que pide `comun.mjs` (playwright, psql, base local, build)
 *   MOTOR=webkit node frontend/scripts/verificar-todo.mjs  # los que WebKit puede correr; los demás salen como saltados
 *
 * En WebKit, un guion entero que no corre sale con su motivo (`SOLO_CHROMIUM`), los pasos saltados dentro de uno salen
 * con el suyo, y la última línea los suma. Un guion en verde que no diga cuántos pasos corrió pone la corrida en rojo.
 *
 * Cada guion prepara su propio servidor. Se recoge el código de salida de **cada uno**, con un plazo por guion y sin
 * reintentos; sale con 1 si alguno no salió con 0. Su salida va a un registro que sólo se enseña, y sólo se copia a
 * `CARTA_GUIONES_REGISTROS` (lo que la CI sube al fallar), después de comprobar que no lleva códigos de mesa, llaves,
 * pases ni cookies: si lleva algo así, no se enseña ni se copia y la corrida falla. Tampoco si los códigos de la corrida
 * no se pueden leer; los registros quedan entonces en la carpeta que dice el mensaje.
 */
import { spawn } from 'node:child_process';
import { closeSync, copyFileSync, mkdirSync, mkdtempSync, openSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { AVISO_WEBKIT, MOTOR, psqlEn, SOLO_CHROMIUM, urlDeLaBase, WEBKIT } from './comun.mjs';

const CARPETA = fileURLToPath(new URL('.', import.meta.url));
const TODOS = [
  'verificar-eventos', 'verificar-pwa', 'verificar-personal', 'verificar-camara', 'verificar-correo', 'verificar-baja', 'verificar-panel',
];
const GUIONES = TODOS.filter((nombre) => !(WEBKIT && nombre in SOLO_CHROMIUM));
// El doble del más lento en GitHub (`verificar-panel`, 293 s el 23 de diciembre de 2026).
const PLAZO_MS = 10 * 60_000;

const CON_FORMA_DE_CREDENCIAL = [
  ['una llave en una dirección', /llave#[A-Za-z0-9_-]{8,}/],
  ['un código de mesa en una ruta', /\/m\/(?!llave\b|mesa\b)[A-Za-z0-9_-]{20,}/],
  ['el pase de un correo', /\b[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/],
  ['una cookie de Carta', /carta_(?:invitado|aparato|personal|linea_panel)=[A-Za-z0-9._-]{8,}/],
  ['un pase (JWT)', /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./],
  ['una cabecera Bearer', /Bearer\s+[A-Za-z0-9._-]{16,}/],
  ['un token de guion', /\b[0-9a-f]{64}\b/],
  ['unas cifras de entrada', /cifras\W{1,4}\d{6}\b/i],
];

/** Qué lleva el texto que no debe salir (sólo el nombre de cada cosa, nunca el valor). */
export function loQueNoDebeSalir(texto, codigosDeMesa = []) {
  const hallado = CON_FORMA_DE_CREDENCIAL.filter(([, forma]) => forma.test(texto)).map(([nombre]) => nombre);
  if (codigosDeMesa.some((codigo) => texto.includes(codigo))) hallado.push('el código de una mesa');
  return hallado;
}

/** Lo que cada guion dijo que saltó y cuántos pasos corrió (la línea de `resumirMotor`), o `null` si no lo dijo. */
export function resumenDeWebkit(texto) {
  const resumen = /^(\d+) pasos, (\d+) saltados en webkit\.$/m.exec(texto);
  return resumen && { corridos: Number(resumen[1]), saltados: Number(resumen[2]), lineas: texto.split('\n').filter((l) => l.startsWith('⊘ ')) };
}

/** Los códigos de mesa de las bases que crearon los guiones de esta corrida. */
function codigosDeEstaCorrida(desde) {
  const base = urlDeLaBase();
  const bases = psqlEn(base, "select datname from pg_database where datname like 'carta\\_guion\\_%'")
    .split('\n')
    .filter((nombre) => Number(nombre.split('_')[2]) >= desde);
  return bases.flatMap((nombre) => {
    const url = new URL(base.href);
    url.pathname = `/${nombre}`;
    // Una base a medio migrar (el guion murió al prepararla) no tiene mesas.
    if (psqlEn(url, "select to_regclass('public.mesa') is not null") !== 't') return [];
    return psqlEn(url, 'select codigo_publico from mesa').split('\n').filter(Boolean);
  });
}

const vivos = new Set();

function correr(nombre, registro) {
  const inicio = Date.now();
  const salida = openSync(registro, 'w', 0o600);
  const hijo = spawn(process.execPath, [join(CARPETA, `${nombre}.mjs`)], { detached: true, stdio: ['ignore', salida, salida] });
  closeSync(salida);
  vivos.add(hijo);
  return new Promise((listo) => {
    // `comun.mjs` apaga su servidor con SIGTERM; si ni así, SIGKILL (y el servidor se apaga solo).
    const plazo = setTimeout(() => {
      process.kill(-hijo.pid, 'SIGTERM');
      setTimeout(() => vivos.has(hijo) && process.kill(-hijo.pid, 'SIGKILL'), 20_000).unref();
    }, PLAZO_MS);
    hijo.on('close', (codigo, senal) => {
      clearTimeout(plazo);
      vivos.delete(hijo);
      listo({ nombre, registro, codigo: codigo ?? senal, segundos: Math.round((Date.now() - inicio) / 1000) });
    });
  });
}

async function main() {
  console.log(`Motor: ${MOTOR}.`);
  if (WEBKIT) console.log(AVISO_WEBKIT);
  urlDeLaBase(); // antes de lanzar nada
  const desde = Date.now();
  const carpeta = mkdtempSync(join(tmpdir(), 'carta-guiones-'));
  for (const senal of ['SIGINT', 'SIGTERM']) {
    process.on(senal, () => {
      for (const hijo of vivos) process.kill(-hijo.pid, 'SIGTERM');
      process.exit(130);
    });
  }
  const resultados = await Promise.all(GUIONES.map((nombre) => correr(nombre, join(carpeta, `${nombre}.log`))));
  for (const r of resultados) console.log(`${r.nombre}: salida ${r.codigo}, ${r.segundos} s`);

  let codigos;
  try {
    codigos = codigosDeEstaCorrida(desde);
  } catch (error) {
    // Sin los códigos no se puede saber si un registro lleva alguno.
    console.log(`FALLO — ${error.message} No se pudieron leer los códigos de mesa: los registros no se enseñan y quedan en ${carpeta}`);
    process.exitCode = 1;
    return;
  }
  const rojos = resultados.filter((r) => r.codigo !== 0);
  // Sin códigos sólo es sospechoso si algún guion salió en 0, porque ése sembró mesas. Si todos fallaron al prepararse
  // no hay código que buscar, y sus registros son lo único que dice la causa.
  let limpios = codigos.length > 0 || rojos.length === resultados.length;
  if (!limpios) console.log(`FALLO — no hay códigos de mesa de esta corrida: los registros no se enseñan y quedan en ${carpeta}`);
  for (const r of resultados) {
    const hallado = loQueNoDebeSalir(readFileSync(r.registro, 'utf8'), codigos);
    if (hallado.length === 0) continue;
    limpios = false;
    console.log(`FALLO — el registro de ${r.nombre} lleva ${hallado.join(', ')}: ningún registro se enseña ni se sube.`);
  }

  if (limpios && rojos.length > 0) {
    const destino = process.env.CARTA_GUIONES_REGISTROS;
    if (destino) mkdirSync(destino, { recursive: true });
    for (const r of rojos) {
      console.log(`\n──────── ${r.nombre} ────────\n${readFileSync(r.registro, 'utf8')}`);
      if (destino) copyFileSync(r.registro, join(destino, `${r.nombre}.log`));
    }
  }
  const contado = !WEBKIT || !limpios || informarDeWebkit(resultados);
  const bien = limpios && rojos.length === 0 && contado;
  if (bien) console.log(`Los ${GUIONES.length} guiones en verde (${codigos.length} códigos de mesa buscados en sus registros).`);
  process.exitCode = bien ? 0 : 1;
}

/** Lo que se saltó, con su motivo, y la suma. Devuelve `false` si un guion en verde no dijo cuántos pasos corrió. */
function informarDeWebkit(resultados) {
  let corridos = 0;
  let saltados = 0;
  let todos = true;
  for (const nombre of TODOS.filter((n) => n in SOLO_CHROMIUM)) console.log(`⊘ saltado en webkit — ${nombre}, entero: ${SOLO_CHROMIUM[nombre]}`);
  for (const r of resultados) {
    const resumen = resumenDeWebkit(readFileSync(r.registro, 'utf8'));
    if (!resumen) {
      if (r.codigo === 0) console.log(`FALLO — ${r.nombre} salió en verde sin decir cuántos pasos corrió.`);
      todos &&= r.codigo !== 0;
      continue;
    }
    console.log(`${r.nombre}: ${resumen.corridos} pasos, ${resumen.saltados} saltados en webkit.`);
    for (const linea of resumen.lineas) console.log(linea);
    corridos += resumen.corridos;
    saltados += resumen.saltados;
  }
  console.log(`En total: ${corridos} pasos, ${saltados} saltados en webkit, y ${TODOS.length - GUIONES.length} guiones enteros sin correr.`);
  return todos;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main().catch((error) => {
    console.log('FALLO —', error instanceof Error ? error.message : 'no se pudieron correr los guiones.');
    process.exitCode = 1;
  });
}
