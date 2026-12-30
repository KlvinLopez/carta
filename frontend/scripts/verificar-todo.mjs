#!/usr/bin/env node
/**
 * Los doce `verificar-*` (el de la PWA, en dos mitades), cinco a la vez (tres en WebKit) y la letra sola al final: los trabajos «Guiones de Chromium» y
 * «Guiones de WebKit» de la CI, y vale igual en local.
 *
 *   node frontend/scripts/verificar-todo.mjs               # con lo que pide `comun.mjs` (playwright, psql, base local, build)
 *   MOTOR=webkit node frontend/scripts/verificar-todo.mjs  # los que WebKit puede correr; los demás salen como saltados
 *
 * En los dos motores, un guion en verde que no diga cuántos pasos corrió, o que no corra los que declara (`pasos.mjs`),
 * pone la corrida en rojo. En WebKit, un guion entero que no corre sale con su motivo (`SOLO_CHROMIUM`), los pasos
 * saltados dentro de uno salen con el suyo, y la última línea los suma.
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
import { faltaDePasos, resumenDePasos } from './pasos.mjs';

const CARPETA = fileURLToPath(new URL('.', import.meta.url));
/**
 * En el orden en que entran: los largos primero, y los que levantan más de una API cuando ya terminó alguno. «N/M» es la
 * mitad de un guion (`--parte`): `verificar-pwa` entero tardaba de 453 a 531 s en WebKit, y en una máquina lenta de la CI lo
 * cortó el plazo sin que fallara nada (30 de diciembre de 2026).
 */
const TODOS = [
  'verificar-panel', 'verificar-eventos', 'verificar-pwa 1/2', 'verificar-pwa 2/2', 'verificar-personal',
  'verificar-legales', 'verificar-camara', 'verificar-correo', 'verificar-baja', 'verificar-textos', 'verificar-google', 'verificar-alergenos',
  'verificar-letra',
];
const GUIONES = TODOS.filter((nombre) => !(WEBKIT && nombre in SOLO_CHROMIUM));
// El más lento en GitHub tarda 433 s en una máquina lenta (`verificar-personal` en WebKit, 30 de diciembre de 2026).
const PLAZO_MS = 10 * 60_000;
// El que corre solo tiene lo que deja el trabajo de WebKit (25 min, con unos 9 de preparación y de los demás guiones).
const PLAZO_SOLO_MS = 13 * 60_000;
// Cada guion levanta de una a cinco API sobre el mismo PostgreSQL, que admite 100 conexiones, y todos a la vez casi las
// gastan. Así la corrida dura lo mismo: lo que el más lento. Cuántas usa: `select count(*) from pg_stat_activity`.
// En WebKit, tres: con cinco, en las máquinas lentas de la CI salían en rojo pasos que esperan a que la página pinte (un
// botón «quieto», un texto que enseña el CSS). Lectura, no probada: le faltaba máquina. No tarda más: manda `verificar-eventos`.
const A_LA_VEZ = WEBKIT ? 3 : 5;
/** Corren solos, cuando ya terminaron los demás: miden cientos de pantallas seguidas y dejaban sin máquina a los otros. */
const SOLOS = ['verificar-letra'];

const CON_FORMA_DE_CREDENCIAL = [
  ['una llave en una dirección', /llave#[A-Za-z0-9_-]{8,}/],
  ['un código de mesa en una ruta', /\/m\/(?!llave\b|mesa\b)[A-Za-z0-9_-]{20,}/],
  ['el enlace de «Usar este teléfono»', /pase(?:=|%3D|"\s*:\s*")[A-Za-z0-9_-]{8,}/i],
  ['el pase de un correo', /\b[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/],
  ['una cookie de Carta', /carta_(?:invitado|aparato|personal|linea_panel)=[A-Za-z0-9._-]{8,}/],
  ['un pase (JWT)', /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./],
  ['una cabecera Bearer', /Bearer\s+[A-Za-z0-9._-]{16,}/],
  ['un token de guion', /\b[0-9a-f]{64}\b/],
  ['unas cifras de entrada', /cifras\W{1,4}\d{6}\b/i],
];

/**
 * Los tres datos de quien opera Carta que usa un guion que encienda los textos legales (ADR-027): inventados, y
 * ningún registro los lleva (AC-49.7).
 */
export const DATOS_LEGALES_DE_PRUEBA = {
  LEGAL_NOMBRE: 'Persona de Prueba Zzyzx',
  LEGAL_DOMICILIO: 'Calle de Ejemplo 404, Colonia Inventada',
  LEGAL_LUGAR: 'Ciudad Ficticia, Estado Imaginario',
};

/** Qué lleva el texto que no debe salir (sólo el nombre de cada cosa, nunca el valor). */
export function loQueNoDebeSalir(texto, codigosDeMesa = []) {
  const hallado = CON_FORMA_DE_CREDENCIAL.filter(([, forma]) => forma.test(texto)).map(([nombre]) => nombre);
  if (Object.values(DATOS_LEGALES_DE_PRUEBA).some((dato) => texto.includes(dato))) hallado.push('un dato legal');
  if (codigosDeMesa.some((codigo) => texto.includes(codigo))) hallado.push('el código de una mesa');
  return hallado;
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
const registroDe = (nombre) => `${nombre.replace(/[ /]/g, '-')}.log`;

function correr(nombre, registro) {
  const inicio = Date.now();
  const salida = openSync(registro, 'w', 0o600);
  const [guion, parte] = nombre.split(' ');
  const hijo = spawn(process.execPath, [join(CARPETA, `${guion}.mjs`), ...(parte ? ['--parte', parte] : [])], { detached: true, stdio: ['ignore', salida, salida] });
  closeSync(salida);
  vivos.add(hijo);
  return new Promise((listo) => {
    // `comun.mjs` apaga su servidor con SIGTERM; si ni así, SIGKILL (y el servidor se apaga solo).
    let cortado = false;
    const plazo = setTimeout(() => {
      cortado = true;
      process.kill(-hijo.pid, 'SIGTERM');
      setTimeout(() => vivos.has(hijo) && process.kill(-hijo.pid, 'SIGKILL'), 20_000).unref();
    }, SOLOS.includes(nombre) ? PLAZO_SOLO_MS : PLAZO_MS);
    hijo.on('close', (codigo, senal) => {
      clearTimeout(plazo);
      vivos.delete(hijo);
      listo({ nombre, registro, cortado, codigo: codigo ?? senal, segundos: Math.round((Date.now() - inicio) / 1000) });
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
  const resultados = [];
  let siguiente = 0;
  const acompanados = GUIONES.filter((nombre) => !SOLOS.includes(nombre));
  const correrEl = async (nombre) => {
    resultados[GUIONES.indexOf(nombre)] = await correr(nombre, join(carpeta, registroDe(nombre)));
  };
  const turno = async () => {
    while (siguiente < acompanados.length) await correrEl(acompanados[siguiente++]);
  };
  await Promise.all(Array.from({ length: A_LA_VEZ }, turno));
  for (const nombre of GUIONES.filter((n) => SOLOS.includes(n))) await correrEl(nombre);
  for (const r of resultados) console.log(`${r.nombre}: salida ${r.codigo}, ${r.segundos} s${r.cortado ? ' (lo cortó su plazo)' : ''}`);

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
      if (destino) copyFileSync(r.registro, join(destino, registroDe(r.nombre)));
    }
  }
  const contado = !limpios || informarDePasos(resultados);
  const bien = limpios && rojos.length === 0 && contado;
  if (bien) console.log(`Los ${GUIONES.length} guiones en verde (${codigos.length} códigos de mesa buscados en sus registros).`);
  process.exitCode = bien ? 0 : 1;
}

/**
 * Los pasos de cada guion y, en WebKit, lo que se saltó con su motivo. Devuelve `false` si un guion en verde no dijo
 * cuántos pasos corrió o no corrió los que declara, aunque haya salido con 0.
 */
function informarDePasos(resultados) {
  let corridos = 0;
  let saltados = 0;
  let todos = true;
  if (WEBKIT) for (const nombre of TODOS.filter((n) => n in SOLO_CHROMIUM)) console.log(`⊘ saltado en webkit — ${nombre}, entero: ${SOLO_CHROMIUM[nombre]}`);
  for (const r of resultados) {
    const resumen = resumenDePasos(readFileSync(r.registro, 'utf8'));
    const falta = faltaDePasos(resumen);
    if (falta) {
      console.log(`FALLO — ${r.nombre}: ${falta}.`);
      todos = false;
    }
    if (!resumen) continue;
    console.log(`${r.nombre}: ${resumen.corridos} pasos, ${resumen.saltados} saltados en ${MOTOR}.`);
    for (const linea of resumen.saltos) console.log(linea);
    // En qué se le fue el tiempo, si lo dice: el que corre solo es el que llega al plazo.
    for (const [linea] of readFileSync(r.registro, 'utf8').matchAll(/^Tiempos sumados: .*$/gm)) console.log(`${r.nombre}: ${linea}`);
    // Y lo que midió, si mide algo: en WebKit es la única forma de tener sus cifras (`medir-menu-viejo.mjs`). Sólo números.
    for (const [linea] of readFileSync(r.registro, 'utf8').matchAll(/^RESULTADO .*$/gm)) console.log(`${r.nombre}: ${linea}`);
    corridos += resumen.corridos;
    saltados += resumen.saltados;
  }
  const enteros = TODOS.length - GUIONES.length;
  console.log(`En total: ${corridos} pasos, ${saltados} saltados en ${MOTOR}, y ${enteros} guiones enteros sin correr.`);
  return todos;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main().catch((error) => {
    console.log('FALLO —', error instanceof Error ? error.message : 'no se pudieron correr los guiones.');
    process.exitCode = 1;
  });
}
