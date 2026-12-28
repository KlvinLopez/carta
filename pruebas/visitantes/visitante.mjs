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
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { decir, limpio, PIN_DESARROLLO, urlDeLaBase } from '../../frontend/scripts/comun.mjs';
import { salidaOcupada } from '../../frontend/scripts/noche-vigia.mjs';
import { negarDireccion } from '../../frontend/scripts/noche-plan.mjs';
import { loQueNoDebeSalir } from '../../frontend/scripts/verificar-todo.mjs';

import { abrirMcp } from './mcp.mjs';
import { correrModelo, ESFUERZO, MODELO } from './modelo.mjs';
import { prepararMundo } from './mundo.mjs';
import { instrucciones, PERSONAJES, TOPE_DE_PASOS } from './personajes.mjs';
import { correrRobot } from './robot.mjs';

const USO = `Uso: visitante.mjs <${Object.keys(PERSONAJES).join('|')}> (--robot | --con-modelo) [--salida CARPETA] [--tope N] [--ritmo R] [--modelo M] [--esfuerzo E]`;

/** Lo que parece una dirección: con esquema, `nombre:puerto`, `localhost` o una IP. */
const PARECE_DIRECCION = /^([a-z][a-z0-9+.-]*:\/\/|localhost\b|\[[0-9a-f:]+\]|\d{1,3}(\.\d{1,3}){3}\b|[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(:\d+)?(\/|$)|[a-z0-9-]+:\d+)/i;

export function leerArgumentos(argumentos) {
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
  return opciones;
}

/** Seis cifras o el PIN, también dichos de uno en uno («4 8 2 9 1 3»): lo que `limpio` no ve. Los precios no. */
const PIN_SUELTO = new RegExp(`(?<![\\d$])${[...PIN_DESARROLLO].join('[ ·-]?')}(?![\\d])`, 'g');
export function tachar(texto) {
  return limpio(texto)
    .replace(/(?<![\d$]|\d[.,])\d(?:[ ·-]?\d){5}(?!\d|[.,]\d)/g, '<cifras>')
    .replace(PIN_SUELTO, '<pin>')
    .replace(/\b[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}\b/g, '<codigo-de-aparato>');
}

/** `tachar` en cada texto de una estructura; los números (tokens, segundos) quedan como están. */
export function tacharTodo(valor) {
  if (typeof valor === 'string') return tachar(valor);
  if (Array.isArray(valor)) return valor.map(tacharTodo);
  if (valor && typeof valor === 'object') return Object.fromEntries(Object.entries(valor).map(([k, v]) => [k, tacharTodo(v)]));
  return valor;
}

async function main() {
  const opciones = leerArgumentos(process.argv.slice(2));
  urlDeLaBase(); // la base también es una dirección: sólo la de esta máquina
  const salida = resolve(opciones.salida ?? mkdtempSync(join(tmpdir(), 'carta-visitante-')));
  const ocupada = salidaOcupada(salida);
  if (ocupada) throw new Error(ocupada);
  mkdirSync(salida, { recursive: true });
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

  const escrito = `${JSON.stringify(tacharTodo(datos), null, 2)}\n`;
  writeFileSync(join(salida, 'corrida.json'), escrito);
  const hallado = loQueNoDebeSalir(readFileSync(join(salida, 'corrida.json'), 'utf8'), codigos);
  if (hallado.length > 0) {
    throw new Error(`La salida lleva ${hallado.join(', ')}: no se enseña ni se sube (AC-46.10).`);
  }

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
