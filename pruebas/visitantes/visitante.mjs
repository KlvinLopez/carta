#!/usr/bin/env node
/**
 * Un visitante sin guion (T-4.68, Spec 008, US-46). Cómo se corre y qué deja: `LEEME.md`.
 *
 *   NODE_PATH="$(npm root -g)" node pruebas/visitantes/visitante.mjs <personaje> --robot
 *   NODE_PATH="$(npm root -g)" node pruebas/visitantes/visitante.mjs <personaje> --con-modelo
 *
 * **No recibe ninguna dirección** (AC-46.9): levanta su propio servidor con base nueva en esta máquina. **Con modelo
 * gasta del plan de Claude**: sólo corre si se pide con `--con-modelo`.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { decir, limpio, PIN_DESARROLLO, urlDeLaBase } from '../../frontend/scripts/comun.mjs';
import { salidaOcupada } from '../../frontend/scripts/noche-vigia.mjs';
import { negarDireccion } from '../../frontend/scripts/noche-plan.mjs';
import { loQueNoDebeSalir } from '../../frontend/scripts/verificar-todo.mjs';

import { abrirMcp } from './mcp.mjs';
import { correrModelo, ESFUERZO, MODELO, salirConSenales } from './modelo.mjs';
import { prepararMundo } from './mundo.mjs';
import { instrucciones, PERSONAJES, TOPE_DE_PASOS } from './personajes.mjs';
import { correrRobot } from './robot.mjs';

const USO = `Uso: visitante.mjs <${Object.keys(PERSONAJES).join('|')}> (--robot | --con-modelo) [--salida CARPETA] [--tope N] [--ritmo R] [--modelo M] [--esfuerzo E]`;

/** Lo que parece una dirección: con esquema, `nombre:puerto`, `localhost` o una IP. */
const PARECE_DIRECCION = /^([a-z][a-z0-9+.-]*:\/\/|localhost\b|\[[0-9a-f:]+\]|\d{1,3}(\.\d{1,3}){3}\b|[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(:\d+)?(\/|$)|[a-z0-9-]+:\d+)/i;

export function leerArgumentos(argumentos, entorno = process.env) {
  const opciones = { personaje: null, robot: false, conModelo: false, salida: null, tope: TOPE_DE_PASOS, ritmo: 1, modelo: MODELO, esfuerzo: ESFUERZO };
  // Primero, todos: una dirección se rechaza diga lo que diga la opción que la trae.
  argumentos.forEach((argumento, i) => {
    const texto = argumento.split(/=(.*)/s)[1] ?? argumento;
    const esCarpeta = argumentos[i - 1] === '--salida' || argumento.startsWith('--salida=');
    if (esCarpeta ? texto.includes('://') : PARECE_DIRECCION.test(texto)) throw new Error(`El visitante no recibe ninguna dirección. ${negarDireccion(texto)}`);
  });
  for (let i = 0; i < argumentos.length; i += 1) {
    const [nombre, pegado] = argumentos[i].split(/=(.*)/s);
    const valor = () => {
      const v = pegado ?? argumentos[(i += 1)];
      if (v === undefined || v === '') throw new Error(`Falta el valor de ${nombre}.`);
      return v;
    };
    if (nombre === '--robot') opciones.robot = true;
    else if (nombre === '--con-modelo') opciones.conModelo = true;
    else if (nombre === '--salida') opciones.salida = valor();
    else if (nombre === '--modelo') opciones.modelo = valor();
    else if (nombre === '--esfuerzo') opciones.esfuerzo = valor();
    else if (nombre === '--tope') {
      opciones.tope = Number(valor());
      if (!Number.isInteger(opciones.tope) || opciones.tope < 1 || opciones.tope > 200) throw new Error('--tope quiere un entero de 1 a 200.');
    } else if (nombre === '--ritmo') {
      opciones.ritmo = Number(valor());
      if (!(opciones.ritmo > 0 && opciones.ritmo <= 5)) throw new Error('--ritmo quiere un número de 0 a 5.');
    } else if (!opciones.personaje && Object.hasOwn(PERSONAJES, nombre)) opciones.personaje = nombre;
    else throw new Error(`No entiendo «${argumentos[i]}».\n${USO}`);
  }
  if (!opciones.personaje) throw new Error(USO);
  if (opciones.robot === opciones.conModelo) throw new Error(`Di una: --robot (sin modelo) o --con-modelo (gasta del plan).\n${USO}`);
  // El navegador del visitante sólo resuelve nombres de esta máquina por una opción de Chromium (AC-46.9).
  if ((entorno.MOTOR ?? 'chromium') !== 'chromium') throw new Error('El visitante sólo corre en Chromium: quita `MOTOR`. El candado de red es de ese navegador.');
  return opciones;
}

/** Lo que se pone entre una cifra y otra al decirlas de una en una: «4 8 2», «4, 8, 2», «4-8-2», «4, 8 y 2». */
const ENTRE_CIFRAS = String.raw`(?:\s*(?:[,;·-]|\by\b)?\s*)`;
/** El PIN junto o en grupos, y dicho de una en una. «1,234,567» no es ninguno. */
const PIN_JUNTO = new RegExp(String.raw`(?<![\d$])${[...PIN_DESARROLLO].join('[ ·-]?')}(?!\d)`, 'g');
const PIN_DE_UNA_EN_UNA = new RegExp(String.raw`(?<![\d$])${[...PIN_DESARROLLO].map((c) => `${c}(?!\\d)`).join(ENTRE_CIFRAS)}`, 'g');
/** Seis cifras sueltas, con lo que sea de lo de arriba en medio. Un precio («$1,234.00») no lo es. */
const DE_UNA_EN_UNA = new RegExp(String.raw`(?<![\d$]|\d[.,])\d(?!\d)(?:${ENTRE_CIFRAS}\d(?!\d)){5}(?![.,]\d)`, 'g');
/** Seis cifras juntas o en grupos («482913», «48 29 13»). */
const EN_GRUPOS = /(?<![\d$]|\d[.,])\d(?:[ ·-]?\d){5}(?!\d|[.,]\d)/g;
/** Una fecha, con su hora o sin ella: tiene más de seis cifras seguidas y no es un secreto. */
const FECHA = /(20\d\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?)?)/;

/** `limpio` más lo que él no ve: las cifras y el PIN, también dichos de una en una, y el código de un aparato. */
export function tachar(texto) {
  return limpio(texto)
    .split(FECHA)
    .map((trozo, i) =>
      i % 2 === 1
        ? trozo // la fecha, tal cual
        : trozo
            .replace(DE_UNA_EN_UNA, '<cifras>')
            .replace(EN_GRUPOS, '<cifras>')
            .replace(PIN_JUNTO, '<pin>')
            .replace(PIN_DE_UNA_EN_UNA, '<pin>')
            .replace(/\b[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}\b/g, '<codigo-de-aparato>'),
    )
    .join('');
}

/** `tachar` en cada texto de una estructura; los números (tokens, segundos) quedan como están. */
export function tacharTodo(valor) {
  if (typeof valor === 'string') return tachar(valor);
  if (Array.isArray(valor)) return valor.map(tacharTodo);
  if (valor && typeof valor === 'object') return Object.fromEntries(Object.entries(valor).map(([k, v]) => [k, tacharTodo(v)]));
  return valor;
}

/** El candado de la carpeta de salida: se pone una sola vez, aunque dos corridas la hayan visto vacía a la vez. */
export function ponerCandado(salida) {
  try {
    writeFileSync(join(salida, '.candado'), `${process.pid}\n`, { flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`--salida ${salida} es de otra corrida: cada una quiere su carpeta.`);
    throw error;
  }
}

/** La carpeta de una corrida: nueva o vacía, y suya. */
export function apartarSalida(salida) {
  const ocupada = salidaOcupada(salida);
  if (ocupada) throw new Error(ocupada);
  mkdirSync(salida, { recursive: true });
  ponerCandado(salida);
}

/**
 * Escribe `corrida.json`, ya tachado, **sólo si pasa la revisión de la noche** (`loQueNoDebeSalir`). Si no pasa, no
 * queda ni el archivo ni las capturas de la corrida (AC-46.10).
 */
export function guardar(salida, datos, codigos) {
  const escrito = `${JSON.stringify(tacharTodo(datos), null, 2)}\n`;
  const hallado = loQueNoDebeSalir(escrito, codigos);
  if (hallado.length > 0) {
    for (const nombre of readdirSync(salida)) if (nombre.endsWith('.jpg')) rmSync(join(salida, nombre));
    throw new Error(`La salida lleva ${hallado.join(', ')}: no se guarda nada de la corrida (AC-46.10).`);
  }
  writeFileSync(join(salida, 'corrida.json'), escrito);
}

async function main() {
  const opciones = leerArgumentos(process.argv.slice(2));
  salirConSenales(); // antes de levantar nada: el navegador atiende estas señales y sin esto el proceso no sale
  urlDeLaBase(); // la base también es una dirección: sólo la de esta máquina
  const salida = resolve(opciones.salida ?? mkdtempSync(join(tmpdir(), 'carta-visitante-')));
  apartarSalida(salida);
  const personaje = PERSONAJES[opciones.personaje];

  decir(`Visitante: ${opciones.personaje} · ${opciones.robot ? 'robot, sin modelo' : `modelo ${opciones.modelo}, esfuerzo ${opciones.esfuerzo}`} · tope ${opciones.tope} · salida ${salida}`);
  const inicio = Date.now();
  const mundo = await prepararMundo(personaje, { carpeta: salida, tope: opciones.tope, ritmo: opciones.ritmo });
  let mcp;
  let datos;
  let codigos = [];
  try {
    mcp = await abrirMcp(mundo.telefono);
    const sistema = instrucciones(personaje, opciones.tope);
    const corrida = opciones.robot
      ? await correrRobot({ mundo, mcp, personaje })
      : await correrModelo({ sistema, primero: personaje.primero, mcp, modelo: opciones.modelo, esfuerzo: opciones.esfuerzo });
    if (!mundo.telefono.fin) await mundo.telefono.guardarCaptura('final');
    codigos = mundo.servidor.mesas().map((m) => m.codigo);
    datos = mundo.telefono.datos({
      personaje: opciones.personaje,
      fecha: new Date().toISOString(),
      conModelo: !opciones.robot,
      modelo: opciones.robot ? null : opciones.modelo,
      esfuerzo: opciones.robot ? null : opciones.esfuerzo,
      sabia: { instrucciones: sistema, primerMensaje: personaje.primero },
      segundosEnTotal: Math.round((Date.now() - inicio) / 1000),
      mundo: mundo.resumen(),
      ...corrida,
    });
  } finally {
    mcp?.cerrar();
    await mundo.detener();
  }

  guardar(salida, datos, codigos);

  decir(`Pasos: ${datos.pasos}/${datos.tope} · dudas: ${datos.dudas.length} · terminó: ${datos.fin ? datos.fin.logrado : 'no usó «terminar»'} · ${datos.segundos ?? datos.segundosEnTotal} s`);
  if (datos.consumo) decir(`Consumo: ${JSON.stringify(datos.consumo)}`);
  decir(`La mesa: ${JSON.stringify({ ...datos.mundo, hitos: datos.mundo.hitos?.map((h) => h.que) })}`);
  if (datos.corte) {
    decir(`✗ Se cortó: ${datos.corte}`);
    process.exitCode = 1;
  }
  if (datos.mundo.fallosDelGuion?.length) {
    decir(`✗ La gente con guion falló ${datos.mundo.fallosDelGuion.length} veces: ${datos.mundo.fallosDelGuion[0]}`);
    process.exitCode = 1;
  }
  decir(`Registro y capturas en ${salida}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main().catch((error) => {
    console.error(limpio(`✗ El visitante no corrió: ${error instanceof Error ? error.message : error}`));
    process.exit(2);
  });
}
