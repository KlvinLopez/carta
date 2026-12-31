/**
 * Las pruebas de la herramienta del visitante (T-4.68). Sin modelo, sin credenciales y sin base de datos:
 *
 *   NODE_PATH="$(npm root -g)" node --test pruebas/visitantes/
 *
 * Las de aislamiento usan el CLI de verdad contra una API de mentira en esta máquina; sin `claude` instalado, fallan.
 * Las de los cortes usan `cli-falso.mjs`, que hace lo que la prueba le diga. Las de señales, sólo en Linux.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { esperarA, secreto } from '../../frontend/scripts/comun.mjs';
import { loQueNoDebeSalir } from '../../frontend/scripts/verificar-todo.mjs';

import { abrirApiDeMentira } from './api-de-mentira.mjs';
import { redactar } from './informe.mjs';
import { abrirMcp } from './mcp.mjs';
import { ajenoEnPeticion, argumentos as argumentosDelCli, correrModelo, entornoAislado, lectorDePeticiones, MARGEN_DEL_VIGIA_MS, revisar } from './modelo.mjs';
import { instrucciones, PERSONAJES } from './personajes.mjs';
import { cliente } from './robot.mjs';
import { genteDe } from './mundo.mjs';
import { herramientas, Telefono } from './telefono.mjs';
import { apartarSalida, guardar, leerArgumentos, ponerCandado, tachar, tacharTodo } from './visitante.mjs';

const CLI = fileURLToPath(new URL('./visitante.mjs', import.meta.url));
const FALSO = fileURLToPath(new URL('./cli-falso.mjs', import.meta.url));
const temporales = [];
const temporal = () => {
  const carpeta = mkdtempSync(join(tmpdir(), 'visitante-prueba-'));
  temporales.push(carpeta);
  return carpeta;
};
after(() => temporales.forEach((c) => rmSync(c, { recursive: true, force: true })));

// @ac AC-46.9
test('el visitante no recibe ninguna dirección: ni de fuera ni como opción', () => {
  for (const argumentos of [
    ['mesero-distraido', '--robot', 'https://carta.ejemplo.com/m/abc'],
    ['mesero-distraido', '--robot', '--salida=https://carta.ejemplo.com'],
    ['mesero-distraido', '--robot', 'staging.ejemplo.com'],
    ['mesero-distraido', '--robot', '--url', '10.0.0.7:8000'],
    ['mesero-distraido', '--robot', 'http://localhost:8000'],
  ]) {
    assert.throws(() => leerArgumentos(argumentos), /no recibe ninguna dirección/, argumentos.join(' '));
  }
  assert.equal(leerArgumentos(['mesero-distraido', '--robot', '--salida', '/tmp/x.y', '--ritmo=0.5']).ritmo, 0.5);
});

// @ac AC-46.9
test('corrido de verdad, con una dirección o con una base de fuera, no levanta nada', () => {
  const correr = (argumentos, entorno = {}) => spawnSync(process.execPath, [CLI, ...argumentos], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, ...entorno } });
  const conDireccion = correr(['mesero-distraido', '--robot', 'https://carta.ejemplo.com']);
  assert.equal(conDireccion.status, 2);
  assert.match(conDireccion.stderr, /no recibe ninguna dirección/);
  const conBaseAjena = correr(['mesero-distraido', '--robot'], { DATABASE_URL_SYNC: 'postgresql://u@base.ejemplo.com:5432/carta' });
  assert.equal(conBaseAjena.status, 2);
  assert.match(conBaseAjena.stderr, /DATABASE_URL_SYNC no apunta a esta máquina/);
});

// @ac AC-46.6
test('las acciones del visitante son las de un teléfono: nada de selectores, direcciones ni consola', () => {
  const nombres = herramientas(true).map((h) => h.name);
  assert.deepEqual(nombres, ['mirar', 'tocar', 'escribir', 'deslizar', 'volver', 'esperar', 'ensenar', 'dudar', 'terminar']);
  assert.ok(!herramientas(false).some((h) => h.name === 'ensenar'), 'quien no tiene a quién enseñar no puede');
  const campos = herramientas(true).flatMap((h) => Object.keys(h.inputSchema.properties));
  assert.deepEqual([...new Set(campos)].sort(), ['borrar_antes', 'direccion', 'duda', 'logrado', 'queria', 'resumen', 'segundos', 'texto', 'x', 'y']);
});

// @ac AC-46.6
test('el personaje no sabe nada de Carta más que lo que sabría esa persona', () => {
  // Palabras de la casa, y los botones tal como se llaman en la pantalla (con su mayúscula).
  const palabras = /\b(llave|comandas?|validar|comensal(es)?|entrada)\b|\/(staff|admin|m)\b/i;
  const botones = /Dar entrada|Mesa limpia|\bAtender\b|\bServida\b|Mi orden|Mi mesa|Unirme|Pedidos/;
  for (const [nombre, personaje] of Object.entries(PERSONAJES)) {
    const texto = `${instrucciones(personaje)}\n${personaje.primero}`;
    assert.doesNotMatch(texto, palabras, nombre);
    assert.doesNotMatch(texto, botones, nombre);
  }
});

const PANTALLA = 'PANTALLA-DE-PRUEBA';

/**
 * Una casa de juguete sembrada de señuelos: memoria, cuenta con correo, la carpeta desde donde se lanza y otra «de la
 * sesión». `LLEGAN` son los que un CLI sin protecciones **sí** manda (lo comprueba la prueba de control): sólo ésos
 * dicen algo cuando faltan.
 */
function casaConSenuelos() {
  const [casa, sesion, lanza] = [temporal(), temporal(), temporal()];
  mkdirSync(join(casa, '.claude'), { recursive: true });
  writeFileSync(join(casa, '.claude', 'CLAUDE.md'), 'SENUELO-MEMORIA\n');
  writeFileSync(join(sesion, 'CLAUDE.md'), 'SENUELO-ADICIONAL\n');
  writeFileSync(join(lanza, 'CLAUDE.md'), 'SENUELO-CARPETA\n');
  writeFileSync(join(casa, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, oauthAccount: { emailAddress: 'senuelo-correo@ejemplo.com', accountUuid: '00000000-0000-0000-0000-000000000001', organizationUuid: '00000000-0000-0000-0000-000000000002' } }));
  const LLEGAN = ['SENUELO-MEMORIA', 'SENUELO-CARPETA', 'senuelo-correo', 'userEmail', lanza, "Today's date"];
  return { casa, sesion, lanza, LLEGAN };
}

/** Un entorno mínimo y sin ninguna credencial de verdad: la «cuenta» es un texto inventado. */
const entornoDeMentira = ({ casa, sesion }, url) => ({
  PATH: process.env.PATH,
  HOME: casa,
  ANTHROPIC_BASE_URL: url,
  CLAUDE_CODE_OAUTH_TOKEN: ['de', 'mentira'].join('-'),
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_AUTOUPDATER: '1',
  CLAUDE_CODE_USER_EMAIL: 'senuelo-variable@ejemplo.com',
  CLAUDE_ADDITIONAL_DIRECTORIES: sesion,
  CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1',
});

const MIRAR = { type: 'tool_use', id: 'toolu_1', name: 'mcp__telefono__mirar', input: {} };
const unaVuelta = (n) => (n === 1 ? [MIRAR] : [{ type: 'text', text: 'Listo.' }]);
const telefonoFalso = () => abrirMcp({ puedeEnsenar: false, mirar: async () => ({ texto: PANTALLA }) });

/** El visitante (el CLI de verdad, con sus protecciones) contra la API de mentira, lanzado desde la carpeta sembrada. */
async function lanzar({ entorno = () => ({}), casa = casaConSenuelos(), guion = unaVuelta, telefono = telefonoFalso } = {}) {
  const api = await abrirApiDeMentira(guion);
  const mcp = await telefono();
  const antes = process.cwd();
  process.chdir(casa.lanza);
  try {
    const corrida = await correrModelo({ sistema: 'Eres Lupita.', primero: 'Empieza.', mcp, plazoMs: 60_000, entorno: { ...entornoDeMentira(casa, api.url), ...entorno(api.url) } });
    return { corrida, cuerpos: api.cuerpos };
  } finally {
    process.chdir(antes);
    mcp.cerrar();
    api.cerrar();
  }
}

/** Corre un programa hasta que sale; si pasa el plazo, lo mata. Devuelve el código, o `null` si hubo que matarlo. */
function hastaQueSalga(hijo, plazoMs) {
  return new Promise((listo) => {
    const reloj = setTimeout(() => hijo.kill('SIGKILL'), plazoMs);
    hijo.on('close', (codigo) => {
      clearTimeout(reloj);
      listo(codigo);
    });
  });
}

// @ac AC-46.6
test('el control: un CLI sin protecciones sí manda los señuelos que la prueba de abajo busca', { timeout: 120_000 }, async () => {
  const casa = casaConSenuelos();
  const api = await abrirApiDeMentira(unaVuelta);
  const mcp = await telefonoFalso();
  try {
    const sinNada = ['-p', 'Empieza.', '--mcp-config', JSON.stringify({ mcpServers: { telefono: { type: 'http', url: mcp.url } } }), '--allowedTools', 'mcp__telefono', '--output-format', 'stream-json', '--verbose'];
    await hastaQueSalga(spawn('claude', sinNada, { cwd: casa.lanza, env: entornoDeMentira(casa, api.url), stdio: 'ignore' }), 60_000);
    const todo = JSON.stringify(api.cuerpos);
    assert.deepEqual(casa.LLEGAN.filter((senuelo) => !todo.includes(senuelo)), [], 'un señuelo que ya no llega no prueba nada al faltar');
  } finally {
    mcp.cerrar();
    api.cerrar();
  }
});

// @ac AC-46.6
test('el modelo recibe sólo el personaje, las acciones del teléfono y lo que el teléfono contesta', { timeout: 120_000 }, async () => {
  const casa = casaConSenuelos();
  const { corrida, cuerpos } = await lanzar({ casa });
  assert.equal(corrida.corte, null);
  assert.equal(cuerpos.length, 2);
  assert.equal(corrida.revision.peticiones, 2);
  assert.deepEqual(corrida.revision.sinRevisar, []);
  assert.deepEqual(corrida.revision.ajeno, []);
  const [primera, segunda] = cuerpos;
  assert.deepEqual(
    primera.tools.map((t) => t.name).filter((n) => n !== 'DeferredToolPlaceholder').sort(),
    herramientas(false).map((h) => `mcp__telefono__${h.name}`).sort(),
  );
  // Aparte de la primera frase, a lo más el mensaje vacío con que el CLI repite el esfuerzo.
  assert.deepEqual(primera.messages.filter((m) => m.role !== 'system' || m.content.length > 0).map((m) => m.role), ['user']);
  assert.match(JSON.stringify(segunda.messages), new RegExp(PANTALLA));
  const todo = JSON.stringify(cuerpos);
  assert.deepEqual(casa.LLEGAN.filter((senuelo) => todo.includes(senuelo)), []);
});

/** Para que el CLI crea que habla con Anthropic (por HTTP, con la API de mentira de intermediario): así enciende lo suyo. */
const comoConAnthropic = (mentira) => ({
  ANTHROPIC_BASE_URL: 'http://api.anthropic.com',
  ANTHROPIC_API_KEY: ['de', 'mentira'].join('-'),
  CLAUDE_CODE_OAUTH_TOKEN: undefined,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: undefined,
  HTTP_PROXY: mentira,
  HTTPS_PROXY: mentira,
  NO_PROXY: '127.0.0.1,localhost',
});

// ── Un visitante callado: lo que el CLI mete solo cuando pasan varias respuestas sin texto ───────────────────────

/** Un píxel: la «captura» que contesta el teléfono. */
const CAPTURA = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const CALLADAS = 9;
/** Sólo herramientas, ni una palabra, y al final «Listo». Si dijera algo entre medias, la cuenta del CLI volvería a cero. */
const callado = (n) => (n <= CALLADAS ? [{ ...MIRAR, id: `toolu_${n}` }] : [{ type: 'text', text: 'Listo.' }]);
const telefonoConCapturas = () => abrirMcp({ puedeEnsenar: false, mirar: async () => ({ texto: PANTALLA, imagen: CAPTURA }) });
const conTexto = (cuerpos) => cuerpos.flatMap((c) => c.messages.filter((m) => m.role === 'system' && m.content.length > 0));

/** El CLI de verdad con el entorno del visitante **menos** `sin`: el control de que la protección hace falta. */
async function sinProteccion(sin, { entorno = () => ({}), config = temporal() } = {}) {
  const casa = casaConSenuelos();
  const api = await abrirApiDeMentira(callado);
  const mcp = await telefonoConCapturas();
  try {
    const env = entornoAislado({ ...entornoDeMentira(casa, api.url), ...entorno(api.url) }, { config, crudos: temporal() });
    if (sin) delete env[sin];
    const lista = argumentosDelCli({ sistema: 'Eres Lupita.', primero: 'Empieza.', mcpUrl: mcp.url });
    const codigo = await hastaQueSalga(spawn('claude', lista, { cwd: temporal(), env, stdio: 'ignore' }), 60_000);
    return { codigo, cuerpos: api.cuerpos };
  } finally {
    mcp.cerrar();
    api.cerrar();
  }
}

// @ac AC-46.6
test('un visitante callado nueve vueltas no recibe nada más, y las capturas le llegan', { timeout: 120_000 }, async () => {
  const { corrida, cuerpos } = await lanzar({ guion: callado, telefono: telefonoConCapturas });
  assert.equal(corrida.corte, null);
  assert.deepEqual(corrida.revision.ajeno, []);
  assert.equal(cuerpos.length, CALLADAS + 1);
  assert.deepEqual(conTexto(cuerpos), []);
  const ultima = cuerpos.at(-1).messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).flatMap((b) => (Array.isArray(b.content) ? b.content : []));
  assert.equal(ultima.filter((b) => b.type === 'image').length, CALLADAS);
});

// @ac AC-46.6
test('el control: sin apagar los adjuntos, al visitante callado sí le llega un recordatorio', { timeout: 120_000 }, async () => {
  const { codigo, cuerpos } = await sinProteccion('CLAUDE_CODE_DISABLE_ATTACHMENTS');
  assert.equal(codigo, 0);
  assert.ok(conTexto(cuerpos).length > 0, 'ya no llega: la prueba del visitante callado no prueba nada');
});

/** Una marca remota **inventada**, como la dejaría guardada el CLI: con ella leída, este CLI no pasa de la primera vuelta. */
function conMarca() {
  const config = temporal();
  writeFileSync(join(config, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, cachedGrowthBookFeatures: { tengu_classifier_disabled_surfaces: { inventada: true } } }));
  return config;
}

// @ac AC-46.6
test('una marca remota guardada no le cambia nada al visitante', { timeout: 120_000 }, async () => {
  const { codigo, cuerpos } = await sinProteccion(null, { entorno: comoConAnthropic, config: conMarca() });
  assert.equal(codigo, 0);
  assert.equal(cuerpos.length, CALLADAS + 1);
});

// @ac AC-46.6
test('el control: sin apagar las marcas remotas, la misma marca sí cambia la corrida', { timeout: 120_000 }, async () => {
  const { codigo, cuerpos } = await sinProteccion('DISABLE_GROWTHBOOK', { entorno: comoConAnthropic, config: conMarca() });
  assert.ok(codigo !== 0 || cuerpos.length !== CALLADAS + 1, 'la marca ya no hace nada: la prueba de arriba no prueba nada');
});

// @ac AC-46.6
test('hablando como con la API de verdad, cada petición sigue llevando la conversación entera', { timeout: 120_000 }, async () => {
  // El CLI cree que habla con Anthropic (por HTTP, y el intermediario es la API de mentira) y trae los hilos encendidos.
  const { corrida, cuerpos } = await lanzar({ entorno: (mentira) => ({ ...comoConAnthropic(mentira), CLAUDE_CODE_TETHER_LIVE: '1' }) });
  assert.equal(corrida.corte, null);
  assert.equal(cuerpos.length, 2);
  assert.equal(corrida.revision.peticiones, 2);
  assert.deepEqual(corrida.revision.sinRevisar, []);
  assert.match(JSON.stringify(cuerpos[1].messages), /Empieza\./);
});

// @ac AC-46.6
test('si al visitante le llegara algo de fuera, la corrida se corta y lo dice', () => {
  const esperado = { sistema: 'S', primero: 'P', esperadas: ['mcp__telefono__mirar'] };
  const limpia = { system: [{ type: 'text', text: 'S' }], tools: [{ name: 'mcp__telefono__mirar' }], messages: [{ role: 'user', content: 'P' }] };
  assert.deepEqual(ajenoEnPeticion(limpia, esperado), []);
  const con = (cambio) => ajenoEnPeticion({ ...limpia, ...cambio }, esperado);
  assert.ok(con({ tools: [...limpia.tools, { name: 'Bash' }] }).length);
  assert.ok(con({ system: [...limpia.system, { type: 'text', text: 'El correo de la persona es…' }] }).length);
  assert.ok(con({ messages: [{ role: 'user', content: [{ type: 'text', text: '<system-reminder>…' }, { type: 'text', text: 'P' }] }] }).length);
  assert.ok(con({ messages: [...limpia.messages, { role: 'system', content: 'USD budget' }] }).length);
  assert.ok(con({ messages: [...limpia.messages, { role: 'user', content: [{ type: 'tool_result', content: [{ type: 'text', text: 'ok <system-reminder>x</system-reminder>' }] }] }] }).length);
  // El primer mensaje es la primera frase **exacta**, y sólo ella.
  const otra = 'P y además el correo es…';
  assert.deepEqual(con({ messages: [{ role: 'user', content: otra }] }), [`el primer mensaje no es sólo la primera frase (mensaje 1, ${otra.length} letras)`]);
  assert.deepEqual(con({ messages: [{ role: 'assistant', content: 'P' }] }), ['el primer mensaje no es sólo la primera frase (mensaje 1, 1 letras)']);
  // Por un mensaje posterior es por donde entraría un recordatorio: texto suelto, o junto a lo que contestó el teléfono.
  const resultado = { type: 'tool_result', content: [{ type: 'text', text: 'ok' }] };
  assert.deepEqual(con({ messages: [...limpia.messages, { role: 'user', content: [resultado] }] }), []);
  for (const content of [[{ type: 'text', text: 'Recuerda que…' }], [resultado, { type: 'text', text: 'Recuerda que…' }], 'Recuerda que…']) {
    assert.deepEqual(con({ messages: [...limpia.messages, { role: 'user', content }] }), ['texto que no vino del teléfono (mensaje 2, 13 letras)']);
  }
  // Dice dónde está y cuánto mide, nunca qué dice.
  const metido = [...limpia.messages, { role: 'assistant', content: [] }, { role: 'system', content: [{ type: 'text', text: 'SECRETO-AJENO' }] }];
  assert.deepEqual(con({ messages: metido }), ['un mensaje «system» que no es del teléfono (mensaje 3, 13 letras)']);
  assert.deepEqual(con({ system: [...limpia.system, { type: 'text', text: 'SECRETO-AJENO' }] }), ['texto de más en el encargo (bloque 2, 13 letras)']);
  assert.deepEqual(revisar([limpia, { ...limpia, messages: metido }, { ...limpia, messages: metido }], esperado).ajeno, ['petición 2: un mensaje «system» que no es del teléfono (mensaje 3, 13 letras)']);
});

// @ac AC-46.6
test('una petición que no se sabe revisar no se da por buena: se cuenta y se guarda su forma, sin contenido', () => {
  const esperado = { sistema: 'S', primero: 'P', esperadas: ['mcp__telefono__mirar'] };
  const limpia = { system: [{ type: 'text', text: 'S' }], tools: [{ name: 'mcp__telefono__mirar' }], messages: [{ role: 'user', content: 'P' }] };
  const rara = { messages: [{ role: 'user', content: [{ type: 'text', text: 'SENUELO' }] }] };
  const revision = revisar([limpia, rara], esperado);
  assert.equal(revision.peticiones, 1);
  assert.deepEqual(revision.sinRevisar, [{ claves: ['messages'], herramientas: null, mensajes: 1, bloques: { 'user:text': 1 } }]);
  // Una que sólo trae lo nuevo («thread») tampoco, aunque lleve las acciones.
  assert.equal(revisar([limpia, { ...limpia, thread: { type: 'continue' } }], esperado).sinRevisar.length, 1);
  assert.doesNotMatch(JSON.stringify(revision), /SENUELO/);
});

test('el entorno del visitante no arrastra el de quien lo lanza', () => {
  const env = entornoAislado({ PATH: '/x', CLAUDE_CODE_USER_EMAIL: 'a@b.mx', CLAUDE_ADDITIONAL_DIRECTORIES: '/repo', CCR_SETTINGS_JSON_OVERLAY: '{}' }, { config: '/c', crudos: '/p' });
  assert.equal(env.PATH, '/x');
  assert.equal(env.CLAUDE_CONFIG_DIR, '/c');
  for (const nombre of ['CLAUDE_CODE_USER_EMAIL', 'CLAUDE_ADDITIONAL_DIRECTORIES', 'CCR_SETTINGS_JSON_OVERLAY']) assert.equal(env[nombre], undefined, nombre);
});

// ── Los cortes, con un CLI de mentira ────────────────────────────────────────────────────────────────────────────

const NOMBRES = herramientas(false).map((h) => `mcp__telefono__${h.name}`);
const LIMPIA = { system: [{ type: 'text', text: 'Eres Lupita.' }], tools: NOMBRES.map((name) => ({ name })), messages: [{ role: 'user', content: 'Empieza.' }] };
const AJENA = { ...LIMPIA, system: [...LIMPIA.system, { type: 'text', text: 'El correo de la persona es…' }] };
const INIT = { type: 'system', subtype: 'init', tools: NOMBRES, mcp_servers: [{ name: 'telefono', status: 'connected' }], plugins: [], skills: [] };
const inicio = (cambio = {}) => ({ di: { ...INIT, ...cambio } });
const pide = (peticion = LIMPIA) => ({ peticion });
const contesta = (id) => ({ di: { type: 'assistant', message: { id, model: 'un-modelo', usage: { input_tokens: 1, output_tokens: 1 }, content: [] } } });
const fin = (cambio = {}) => ({ di: { type: 'result', subtype: 'success', is_error: false, num_turns: 1, ...cambio } });
const NORMAL = [inicio(), pide(), contesta('m1')];
/** Para que quien lanza haya leído la respuesta antes de la siguiente petición. */
const SIN_PRISA = { espera: 500 };

/** `correrModelo` con el CLI falso, con su carpeta temporal aparte para ver que no quede nada. */
async function correrFalso(pasos, opciones = {}) {
  const propio = temporal();
  const antes = process.env.TMPDIR;
  process.env.TMPDIR = propio;
  try {
    const corrida = await correrModelo({
      sistema: 'Eres Lupita.',
      primero: 'Empieza.',
      mcp: { url: 'http://127.0.0.1:9/nada', nombres: NOMBRES },
      programa: FALSO,
      entorno: { PATH: process.env.PATH, CLI_FALSO: JSON.stringify(pasos) },
      plazoMs: 20_000,
      ...opciones,
    });
    return { corrida, quedaron: readdirSync(propio) };
  } finally {
    if (antes === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = antes;
  }
}

// @ac AC-46.6
test('el control de los cortes: una corrida del CLI falso sin nada raro no se corta', { timeout: 30_000 }, async () => {
  const { corrida, quedaron } = await correrFalso([...NORMAL, pide(), contesta('m2'), fin()]);
  assert.equal(corrida.corte, null);
  assert.equal(corrida.revision.peticiones, 2);
  assert.deepEqual(quedaron, []);
});

/**
 * `antes`: pasos tras los que el corte tiene que matar al CLI **sin esperar a que acabe**; si la marca aparece, el CLI
 * siguió (y habría seguido gastando).
 */
const CORTES = [
  { caso: 'un plugin de más', antes: [inicio({ plugins: [{ name: 'uno' }] }), pide(), contesta('m1')], corte: /cargó plugins: uno/ },
  { caso: 'una habilidad de más', antes: [inicio({ skills: ['una'] }), pide(), contesta('m1')], corte: /cargó habilidades: una/ },
  { caso: 'una herramienta de más', antes: [inicio({ tools: [...NOMBRES, 'Bash'] })], corte: /las herramientas no son las del teléfono/ },
  { caso: 'un servidor de más', antes: [inicio({ mcp_servers: [{ name: 'telefono', status: 'connected' }, { name: 'otro', status: 'connected' }] })], corte: /los servidores no son sólo el teléfono/ },
  { caso: 'el teléfono sin conectar', antes: [inicio({ mcp_servers: [{ name: 'telefono', status: 'failed' }] })], corte: /los servidores no son sólo el teléfono/ },
  { caso: 'contesta sin haber anunciado con qué arrancaba', antes: [pide(), contesta('m1')], corte: /no anunció con qué arrancaba/ },
  { caso: 'la primera petición lleva algo de fuera', antes: [inicio(), pide(AJENA), contesta('m1')], corte: /algo de fuera en la petición 1: texto de más en el encargo \(bloque 2, 27 letras\)$/ },
  { caso: 'algo de fuera aparece en la segunda petición', antes: [...NORMAL, pide(AJENA), contesta('m2')], corte: /algo de fuera en la petición 2: texto de más en el encargo/ },
  { caso: 'una petición que no es del visitante', antes: [...NORMAL, pide({ messages: [] }), contesta('m2')], corte: /la petición 2 no se puede revisar/ },
  { caso: 'una petición a medio escribir que al completarse trae algo de fuera', antes: [...NORMAL, pide('{"a":'), contesta('m2'), { espera: 500 }, { peticion: AJENA, como: 2 }, contesta('m2')], corte: /algo de fuera en la petición 2/ },
  { caso: 'vuelven los hilos: sólo lo nuevo', antes: [...NORMAL, pide({ ...LIMPIA, thread: { type: 'continue' } }), contesta('m2')], corte: /sólo lo nuevo/ },
  { caso: 'más respuestas que el tope', antes: [...NORMAL, pide(), contesta('m2'), pide(), contesta('m3')], opciones: { respuestasMax: 2 }, corte: /pasó de 2 respuestas/ },
  { caso: 'pasa el plazo', antes: NORMAL, opciones: { plazoMs: 1500 }, corte: /pasó de 0\.025 min/ },
];

for (const { caso, antes, opciones, corte } of CORTES) {
  // @ac AC-46.6
  test(`se corta y lo dice: ${caso}`, { timeout: 30_000 }, async () => {
    const marca = join(temporal(), 'siguio');
    const { corrida, quedaron } = await correrFalso([...antes, { espera: 4000 }, { marca }, fin()], opciones);
    assert.match(corrida.corte ?? '(no se cortó)', corte);
    assert.ok(!existsSync(marca), 'el CLI siguió después de lo que debía cortarlo');
    assert.deepEqual(quedaron, []);
  });
}

/** Lo que sólo se puede saber al acabar. */
const AL_FINAL = [
  { caso: 'algo de fuera en una petición a la que ya no sigue respuesta', pasos: [...NORMAL, SIN_PRISA, pide(AJENA), fin()], corte: /algo de fuera: petición 2: texto de más en el encargo/ },
  { caso: 'el CLI sale con error', pasos: [...NORMAL, { salir: 3, error: 'se rompió' }], corte: /salió con 3: se rompió/ },
  { caso: 'el resultado dice que fue un error', pasos: [...NORMAL, fin({ is_error: true, result: 'sin cupo' })], corte: /salió con 0: sin cupo/ },
  { caso: 'no dejó ninguna petición', pasos: [inicio(), fin()], corte: /no dejó las peticiones/ },
  { caso: 'una petición que no se puede leer', pasos: [...NORMAL, pide('{"a":'), fin()], corte: /1 peticiones no se pudieron revisar/ },
  { caso: 'una petición que no es del visitante y a la que no sigue respuesta', pasos: [...NORMAL, SIN_PRISA, pide({ messages: [] }), fin()], corte: /1 peticiones no se pudieron revisar/ },
  { caso: 'menos peticiones que respuestas', pasos: [...NORMAL, contesta('m2'), contesta('m3'), fin()], corte: /hubo 3 respuestas y sólo 1 peticiones revisadas/ },
];

for (const { caso, pasos, corte } of AL_FINAL) {
  // @ac AC-46.6
  test(`no se da por buena: ${caso}`, { timeout: 30_000 }, async () => {
    const { corrida, quedaron } = await correrFalso(pasos);
    assert.match(corrida.corte ?? '(no se cortó)', corte);
    assert.deepEqual(quedaron, []);
  });
}

// @ac AC-46.6
test('una petición a medio escribir no corta: se vuelve a leer cuando está entera', { timeout: 30_000 }, async () => {
  const { corrida } = await correrFalso([...NORMAL, pide('{"a":'), contesta('m2'), { espera: 500 }, { peticion: LIMPIA, como: 2 }, fin()]);
  assert.equal(corrida.corte, null);
  assert.equal(corrida.revision.peticiones, 2);
});

test('mientras corre, cada petición se lee una sola vez', () => {
  const carpeta = temporal();
  const escribe = (n, texto) => writeFileSync(join(carpeta, `${n}.request.json`), texto);
  const nuevas = lectorDePeticiones(carpeta);
  escribe(1, '{"a":1}');
  assert.deepEqual(nuevas(), [{ numero: 1, cuerpo: { a: 1 } }]);
  escribe(2, '{"a":');
  assert.deepEqual(nuevas(), []);
  escribe(2, '{"a":2}');
  assert.deepEqual(nuevas().map((p) => p.cuerpo), [{ a: 2 }]);
  assert.deepEqual(nuevas(), []);
});

test('el CLI recibe su propio tope de respuestas, uno más que el corte que lo explica', () => {
  const lista = argumentosDelCli({ sistema: 'S', primero: 'P', mcpUrl: 'http://127.0.0.1:9/x', respuestasMax: 7 });
  assert.equal(lista[lista.indexOf('--max-turns') + 1], '8');
});

test('y el CLI de verdad lo respeta: se detiene solo aunque nadie lo corte', { timeout: 120_000 }, async () => {
  const casa = casaConSenuelos();
  // Pide la herramienta mucho más de lo que el tope deja. Acaba a las 12: sin tope, cada petición arrastra las
  // anteriores y en un minuto son gigas.
  const api = await abrirApiDeMentira((n) => (n < 12 ? [{ ...MIRAR, id: `toolu_${n}` }] : [{ type: 'text', text: 'Listo.' }]));
  const mcp = await telefonoFalso();
  try {
    const lista = argumentosDelCli({ sistema: 'Eres Lupita.', primero: 'Empieza.', mcpUrl: mcp.url, respuestasMax: 2 });
    const env = entornoAislado(entornoDeMentira(casa, api.url), { config: temporal(), crudos: temporal() });
    const codigo = await hastaQueSalga(spawn('claude', lista, { cwd: temporal(), env, stdio: 'ignore' }), 60_000);
    assert.notEqual(codigo, null, 'hubo que matarlo');
    assert.ok(api.cuerpos.length <= 4, `pidió ${api.cuerpos.length} veces`);
  } finally {
    mcp.cerrar();
    api.cerrar();
  }
});

// ── Que no siga gastando solo ────────────────────────────────────────────────────────────────────────────────────

/** Vivo de verdad: un zombi ya no gasta nada. Linux. */
function vivo(pid) {
  try {
    return !/^\d+ \(.*\) Z/s.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return false;
  }
}

/**
 * Otro Node que abre un navegador (como `visitante.mjs`: Playwright atiende las señales) y corre al CLI falso, que no
 * acaba y tiene un hijo. Devuelve el proceso, los tres pid y su carpeta temporal.
 */
async function corridaAparte({ plazoMs = 600_000 } = {}) {
  const propio = temporal();
  const pids = join(temporal(), 'pids.json');
  const guion = join(temporal(), 'lanzar.mjs');
  writeFileSync(
    guion,
    `import { chromium } from ${JSON.stringify(join(process.env.NODE_PATH ?? '', 'playwright', 'index.mjs'))};
import { correrModelo } from ${JSON.stringify(new URL('./modelo.mjs', import.meta.url).href)};
await chromium.launch();
await correrModelo({ sistema: 'S', primero: 'P', mcp: { url: 'http://127.0.0.1:9/x', nombres: [] }, programa: ${JSON.stringify(FALSO)}, plazoMs: ${plazoMs}, entorno: { PATH: process.env.PATH, CLI_FALSO: process.env.CLI_FALSO } });
process.exit(0);
`,
  );
  const proceso = spawn(process.execPath, [guion], { stdio: 'ignore', env: { ...process.env, TMPDIR: propio, CLI_FALSO: JSON.stringify([{ nieto: pids }, { espera: 600_000 }]) } });
  const salio = new Promise((listo) => proceso.on('exit', (codigo, senal) => listo(senal ?? codigo)));
  assert.ok(await esperarA(async () => existsSync(pids), { plazo: 30_000 }), 'el CLI falso no arrancó');
  const hijos = JSON.parse(readFileSync(pids, 'utf8'));
  assert.ok(Object.values(hijos).every(vivo));
  const quedanCarpetas = () => readdirSync(propio).filter((n) => n.startsWith('telefono-'));
  const limpiar = () => [proceso.pid, ...Object.values(hijos)].filter(vivo).forEach((pid) => process.kill(pid, 'SIGKILL'));
  return { proceso, salio, hijos, quedanCarpetas, limpiar };
}

const nadieVivo = (hijos) => esperarA(async () => !Object.values(hijos).some(vivo), { plazo: 8000 });

// @ac AC-46.6
test('si el guion muere con kill -9, no queda ningún hijo ni la carpeta con las capturas', { timeout: 90_000 }, async () => {
  const c = await corridaAparte();
  try {
    c.proceso.kill('SIGKILL');
    assert.ok(await nadieVivo(c.hijos), `siguen vivos: ${JSON.stringify(c.hijos)}`);
    assert.deepEqual(c.quedanCarpetas(), []);
  } finally {
    c.limpiar();
  }
});

for (const [senal, codigo] of [['SIGHUP', 129], ['SIGTERM', 143], ['SIGINT', 130]]) {
  // @ac AC-46.6
  test(`con ${senal} el guion sale y no queda ningún hijo`, { timeout: 90_000 }, async () => {
    const c = await corridaAparte();
    try {
      c.proceso.kill(senal);
      const fin = await Promise.race([c.salio, new Promise((r) => setTimeout(() => r('sigue vivo'), 10_000).unref())]);
      assert.equal(fin, codigo);
      assert.ok(await nadieVivo(c.hijos), `siguen vivos: ${JSON.stringify(c.hijos)}`);
      assert.deepEqual(c.quedanCarpetas(), []);
    } finally {
      c.limpiar();
    }
  });
}

// @ac AC-46.6
test('si el guion se queda colgado, el vigía mata al CLI al vencer el plazo', { timeout: 90_000 }, async () => {
  const c = await corridaAparte({ plazoMs: 1000 });
  try {
    c.proceso.kill('SIGSTOP'); // no corre su propio reloj
    assert.ok(await esperarA(async () => !Object.values(c.hijos).some(vivo), { plazo: 1000 + MARGEN_DEL_VIGIA_MS + 6000 }), 'el CLI sigue vivo');
    assert.deepEqual(c.quedanCarpetas(), []);
  } finally {
    c.proceso.kill('SIGCONT');
    c.limpiar();
  }
});

/** Un teléfono de verdad (Chromium) con una página de juguete, sin servidor ni base. */
async function telefonoDePrueba(html, opciones = {}) {
  const { chromium } = await import(join(process.env.NODE_PATH ?? '', 'playwright', 'index.mjs'));
  const navegador = await chromium.launch();
  const telefono = await Telefono.abrir({ navegador, carpeta: temporal(), mundo: { oir: async () => [], ensenar: async () => {} }, tope: 60, puedeEnsenar: false, espera: async () => {}, ...opciones });
  await telefono.principal.setContent(`<meta name="viewport" content="width=device-width">${html}`);
  return { telefono, cerrar: () => navegador.close() };
}

// @ac AC-46.7
test('al llegar al tope de acciones no hace ninguna más y le dice que diga qué no logró', { timeout: 60_000 }, async () => {
  const { telefono, cerrar } = await telefonoDePrueba('<button onclick="document.title = String(Number(document.title) + 1)" style="position:fixed;inset:0">Uno</button>', { tope: 3 });
  try {
    for (let i = 0; i < 3; i += 1) await telefono.tocar({ x: 100, y: 100 });
    const cuarta = await telefono.tocar({ x: 100, y: 100 });
    assert.match(cuarta.texto, /Se acabó tu turno/);
    assert.equal(cuarta.imagen, undefined);
    assert.equal(await telefono.principal.title(), '3');
    assert.equal(telefono.pasos, 3);
    assert.equal(telefono.rechazadas, 1);
    await telefono.terminar({ queria: 'tocar cuatro veces', logrado: 'no', resumen: 'no pude' });
    assert.equal(telefono.fin.queria, 'tocar cuatro veces');
  } finally {
    await cerrar();
  }
});

/** Un aviso como los de Carta: se ve un rato y una animación lo esconde; el teléfono espera a que acabe. */
const AVISOS_DE_JUGUETE = `
<style>.corto { animation: irse 100ms linear 600ms forwards } @keyframes irse { to { opacity: 0; visibility: hidden } }</style>
<button style="height:80px;width:200px" onclick="avisar()">Agregar</button>
<div id="avisos"></div>
<div style="position:relative;height:60px"><div id="debajo"></div><div style="position:absolute;inset:0;background:#000">Tapa</div></div>
<script>
  function poner(donde, texto, papel, estilo, dura) {
    const p = document.createElement('p');
    Object.assign(p, { textContent: texto, style: estilo });
    p.setAttribute('role', papel);
    if (dura) p.className = 'corto';
    document.getElementById(donde).append(p);
    return p;
  }
  function avisar() {
    document.getElementById('avisos').textContent = '';
    poner('avisos', 'Agregado a tu orden', 'status', '', true);
    poner('avisos', 'Tu número es 482913', 'alert', 'pointer-events:none', true);
    poner('avisos', 'Sólo para el lector', 'status', 'position:absolute;width:1px;height:1px;overflow:hidden', true);
    poner('avisos', 'Transparente', 'status', 'opacity:0', true);
    poner('avisos', 'Escondido', 'status', 'visibility:hidden', true);
    poner('debajo', 'Tapado', 'status', '', true);
    poner('avisos', 'Esto se queda', 'alert', '', false);
    const cuenta = poner('avisos', 'Reintentar (9 s)', 'status', '', false);
    cuenta.id = 'cuenta';
    setTimeout(() => (cuenta.textContent = 'Reintentar (8 s)'), 300);
  }
</script>`;

// @ac AC-46.7
test('lo que apareció y se fue antes de la captura se le dice una vez, y nada más', { timeout: 60_000 }, async () => {
  const { telefono, cerrar } = await telefonoDePrueba(AVISOS_DE_JUGUETE);
  try {
    // Antes de que la persona tome el teléfono (mientras se monta su mundo): eso no lo vio.
    await telefono.principal.evaluate(() => window.poner('avisos', 'Antes de mirar', 'status', '', true));
    await new Promise((r) => setTimeout(r, 1000));
    const { texto } = await telefono.tocar({ x: 60, y: 30 });
    assert.deepEqual(texto.split('\n').sort(), ['Un momento se leyó: «Agregado a tu orden»', 'Un momento se leyó: «Tu número es ···»']);
    assert.deepEqual([...telefono.registro[0].unMomento].sort(), ['Agregado a tu orden', 'Tu número es ···']);
    const despues = await telefono.mirar();
    assert.equal(despues.texto, '');
    assert.ok(!('unMomento' in telefono.registro[1]));
    // El que ya iba en la captura, si cambia de número y se va, no es nuevo.
    await telefono.principal.evaluate(() => (document.getElementById('cuenta').textContent = 'Reintentar (7 s)'));
    await new Promise((r) => setTimeout(r, 500));
    await telefono.principal.evaluate(() => document.getElementById('cuenta').remove());
    assert.equal((await telefono.mirar()).texto, '');
    // Lo que pasó mientras no hacía nada también lo leyó.
    await telefono.principal.evaluate(() => window.poner('avisos', 'Tu mesero va en camino', 'status', '', true));
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal((await telefono.mirar()).texto, 'Un momento se leyó: «Tu mesero va en camino»');
    // De muchos de golpe se cuentan los últimos.
    await telefono.principal.evaluate(() => ['uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis'].forEach((n) => window.poner('avisos', `Aviso ${n}`, 'status', '', true)));
    await new Promise((r) => setTimeout(r, 1000));
    assert.deepEqual((await telefono.mirar()).texto.split('\n'), ['dos', 'tres', 'cuatro', 'cinco', 'seis'].map((n) => `Un momento se leyó: «Aviso ${n}»`));
  } finally {
    await cerrar();
  }
});

// @ac AC-46.10
test('de lo que se teclea en un teclado de PIN no se guarda ni dónde se tocó', { timeout: 60_000 }, async () => {
  const teclas = [...'1234567890'].map((n) => `<button style="width:100px;height:60px">${n}</button>`).join('');
  const { telefono, cerrar } = await telefonoDePrueba(`<h1>Tu PIN</h1>${teclas}<input type="text" style="display:block;height:60px">`);
  try {
    await telefono.tocar({ x: 50, y: 110 });
    await telefono.principal.locator('input').focus();
    await telefono.escribir({ texto: '48 29 13' });
    await telefono.escribir({ texto: 'sin cebolla 2' });
    const [toque, cifras, nota] = telefono.registro;
    assert.equal(toque.sinCoordenadas, 'teclado del PIN');
    assert.ok(!('x' in toque) && !('y' in toque));
    assert.equal(cifras.texto, '<cifras>');
    assert.equal(nota.texto, 'sin cebolla 2');
  } finally {
    await cerrar();
  }
});

// @ac AC-46.10
test('lo que se guarda pasa la revisión de la noche: sin cifras, PIN, códigos ni pases', () => {
  const codigo = ['AbCdEfGhIjK', 'lMnOpQrStUv'].join('');
  const cifras = ['482', '913'].join('');
  const sucio = {
    consumo: { entrada: 123456 },
    dicho: [`Mi PIN es 1234 y el de la entrada ${[...cifras].join(' ')}.`, `Entré a /m/${codigo} con ${cifras}; el aparato es ABCD-2345.`],
    precios: 'Total $1,234.00 y $405.00',
  };
  secreto(cifras, 'cifras');
  const limpio = JSON.stringify(tacharTodo(sucio));
  assert.deepEqual(loQueNoDebeSalir(limpio, [codigo]), []);
  assert.doesNotMatch(limpio, new RegExp(`${[...cifras].join(' ?')}|\\b1234\\b|ABCD-2345`));
  assert.match(limpio, /"entrada":123456/);
  assert.match(tachar('Total $1234'), /\$1234/);
});

// @ac AC-46.10
test('las cifras dichas de una en una se tachan, y las fechas no', () => {
  const cifras = ['4', '8', '2', '9', '1', '3'];
  for (const entre of [' ', ', ', ',', '-', ' · ', '; ']) assert.equal(tachar(`su número es ${cifras.join(entre)}.`), 'su número es <cifras>.', JSON.stringify(entre));
  assert.equal(tachar('son 4, 8, 2, 9, 1 y 3'), 'son <cifras>');
  assert.match(tachar('mi PIN: 1, 2, 3, 4'), /<pin>/);
  for (const queda of ['2026-12-28T10:40:38.985Z', 'el 2026-12-28.', '$1,234.00 y $405.00', '1,234,567 tokens', 'consumo $120, propina $85, total $205']) assert.equal(tachar(queda), queda);
});

// @ac AC-46.10
test('las capturas salen con los campos y las cifras tapados', { timeout: 60_000 }, async () => {
  const { telefono, cerrar } = await telefonoDePrueba(
    '<body style="margin:0;background:#fff"><div aria-label="Cifras de la llave: 4 8" style="width:390px;height:100px;background:#fff">48</div><input value="secreto" style="display:block;width:390px;height:100px;border:0;background:#fff"><div style="width:390px;height:100px;background:#fff">libre</div>',
  );
  try {
    const nombre = await telefono.guardarCaptura('prueba');
    const jpg = readFileSync(join(telefono.carpeta, nombre)).toString('base64');
    const colores = await telefono.principal.evaluate(async (datos) => {
      const imagen = new Image();
      imagen.src = `data:image/jpeg;base64,${datos}`;
      await imagen.decode();
      const lienzo = document.createElement('canvas');
      lienzo.width = imagen.width;
      lienzo.height = imagen.height;
      const pincel = lienzo.getContext('2d');
      pincel.drawImage(imagen, 0, 0);
      return [50, 150, 250].map((y) => [...pincel.getImageData(300, y, 1, 1).data].slice(0, 3));
    }, jpg);
    const esVino = (c) => [0x4f, 0x17, 0x28].every((v, i) => Math.abs(c[i] - v) < 24);
    const [deLasCifras, delCampo, libre] = colores;
    assert.ok(esVino(deLasCifras), `las cifras se ven: ${deLasCifras}`);
    assert.ok(esVino(delCampo), `el campo se ve: ${delCampo}`);
    assert.ok(!esVino(libre), 'el control: lo demás no sale tapado');
  } finally {
    await cerrar();
  }
});

// @ac AC-46.7
test('una duda queda con su texto, la pantalla en que estaba y su captura', { timeout: 60_000 }, async () => {
  const { telefono, cerrar } = await telefonoDePrueba('<h1>La cuenta</h1>');
  try {
    await telefono.dudar({ duda: 'no veo cómo pagar' });
    const { dudas } = telefono.datos({});
    assert.deepEqual({ ...dudas[0], captura: undefined }, { numero: 1, paso: 0, pantalla: '«La cuenta»', texto: 'no veo cómo pagar', captura: undefined });
    assert.ok(existsSync(join(telefono.carpeta, dudas[0].captura)), 'sin su captura');
  } finally {
    await cerrar();
  }
});

// @ac AC-46.10
test('corrida.json pasa la revisión antes de escribirse; si no pasa, no queda ni él ni las capturas', () => {
  const salida = temporal();
  const codigo = ['AbCdEfGhIjK', 'lMnOpQrStUv'].join('');
  writeFileSync(join(salida, '01-final.jpg'), 'x');
  guardar(salida, { dicho: ['todo bien'] }, [codigo]);
  assert.deepEqual(readdirSync(salida).sort(), ['01-final.jpg', 'corrida.json']);
  rmSync(join(salida, 'corrida.json'));
  // El código suelto, sin su `/m/`: `tachar` no lo reconoce y la revisión sí.
  assert.throws(() => guardar(salida, { dicho: [`la mesa ${codigo}`] }, [codigo]), /el código de una mesa/);
  assert.deepEqual(readdirSync(salida), []);
});

test('dos corridas no comparten la carpeta de salida', () => {
  const salida = join(temporal(), 'nueva');
  apartarSalida(salida);
  assert.throws(() => apartarSalida(salida), /ya tiene algo dentro/);
  // Las dos la vieron vacía a la vez: la segunda se topa con el candado.
  assert.throws(() => ponerCandado(salida), /es de otra corrida/);
});

test('sin decir si va con modelo, o con las dos cosas, no corre: correr por descuido gastaría del plan', () => {
  assert.throws(() => leerArgumentos(['mesero-distraido'], {}), /Di una/);
  assert.throws(() => leerArgumentos(['mesero-distraido', '--robot', '--con-modelo'], {}), /Di una/);
});

// @ac AC-46.9
test('sólo corre en Chromium: el candado de red de su navegador es suyo', () => {
  assert.throws(() => leerArgumentos(['mesero-distraido', '--robot'], { MOTOR: 'webkit' }), /sólo corre en Chromium/);
  assert.equal(leerArgumentos(['mesero-distraido', '--robot'], { MOTOR: 'chromium' }).robot, true);
});

// @ac AC-46.6
test('un fallo de Playwright no le llega al visitante con selectores ni direcciones', { timeout: 60_000 }, async () => {
  const DELATOR = "locator('button.secreto') en http://127.0.0.1:1234/staff/la-ceiba";
  const { telefono, cerrar } = await telefonoDePrueba('<h1>Mesas</h1>');
  const mcp = await abrirMcp(telefono);
  try {
    telefono.principal.touchscreen.tap = async () => {
      throw new Error(DELATOR);
    };
    const rpc = cliente(mcp.url);
    const tocar = await rpc('tools/call', { name: 'tocar', arguments: { x: 5, y: 5 } });
    assert.match(tocar.content[0].text, /El teléfono no respondió a eso/);
    // Y uno que se escape de la acción entera: el servidor tampoco lo repite.
    telefono.mirar = async () => {
      throw new Error(DELATOR);
    };
    const mirar = await rpc('tools/call', { name: 'mirar', arguments: {} });
    assert.equal(mirar.isError, true);
    const todo = JSON.stringify([tocar, mirar]).replace(/"data":"[^"]+"/g, '');
    assert.doesNotMatch(todo, /locator|secreto|http|staff/);
  } finally {
    mcp.cerrar();
    await cerrar();
  }
});

/** Una corrida de juguete, con lo que `redactar` lee. */
const CORRIDA = {
  pasos: 3, tope: 60, segundos: 61, segundosEnTotal: 70, primeraPeticion: 10, modelo: 'un-modelo', esfuerzo: 'medium',
  consumo: { entrada: 1, salida: 2, cacheLeida: 3, cacheEscrita: 4, usd: 0.5 },
  mundo: { entraron: 2, comandas: ['servida'], llamadas: [], pagosValidados: 2, mesaLibre: true },
  fin: { queria: 'atender', logrado: 'si', resumen: 'bien', captura: '03-final.jpg' },
  sabia: { instrucciones: 'Eres Lupita.', primerMensaje: 'Empieza.' },
  registro: [{ paso: 2, captura: '02-paso.jpg', queda: '«Lupita»' }],
  dudas: [{ numero: 1, paso: 2, pantalla: '«Lupita»', texto: 'no sé cuánto falta', captura: '02-duda.jpg' }],
  revision: { peticiones: 3, sinRevisar: [], ajeno: [] },
};
const JUICIO = {
  titulo: 'de prueba',
  sospechas: [
    { titulo: 'La leve', gravedad: 'baja', duda: 1, supongo: 's', repetir: 'r' },
    { titulo: 'La grave', gravedad: 'alta', paso: 2, vio: 'v', supongo: 's', repetir: 'r' },
  ],
  limites: ['uno'],
};
const redacta = (corrida = CORRIDA, juicio = JUICIO, extra = {}) => redactar(corrida, juicio, { carpeta: 'c', pesos: { guardadas: 2048, cuantas: 2 }, ...extra });

// @ac AC-46.8
test('el informe ordena por gravedad, no deja una duda fuera y avisa si el aislamiento no se comprobó', () => {
  const informe = redacta();
  assert.ok(informe.indexOf('### 1. La grave · gravedad alta') > 0 && informe.indexOf('### 2. La leve · gravedad baja') > 0);
  assert.match(informe, /> no sé cuánto falta/);
  assert.doesNotMatch(informe, /el aislamiento no está comprobado/);
  assert.throws(() => redacta(CORRIDA, { ...JUICIO, sospechas: [JUICIO.sospechas[1]] }), /Faltan en el juicio las dudas 1/);
  assert.throws(() => redacta(CORRIDA, { ...JUICIO, sospechas: [{ ...JUICIO.sospechas[0], gravedad: 'enorme' }] }), /Gravedad desconocida/);
  const sinRevisar = { ...CORRIDA, revision: { peticiones: 1, sinRevisar: [{}, {}], ajeno: [] } };
  const conAviso = redacta(sinRevisar, { ...JUICIO, sinRevisar: { que: 'q', arreglo: 'a', claudeMdBytes: 4000 } });
  assert.match(conAviso, /el aislamiento no está comprobado entero/);
  assert.match(conAviso, /\*\*2 sin mirar\*\*/);
});

test('el informe pone lo repetido a mano tal como se midió', () => {
  const repeticion = { commit: 'abc1234', fecha: '2026-01-02', ancho: 390, alto: 844, platillosPorPersona: 2, mesaAbierta: 2, segundosTrasElAviso: 4, alturas: [{ comensales: 4, hastaAtender: 1873 }], avisos: [{ que: 'llama la misma mesa', pantalla: 'al final', sono: true, igual: true }] };
  const informe = redacta(CORRIDA, JUICIO, { repeticion });
  assert.match(informe, /\| 4 \| 1,873 px \|/);
  assert.match(informe, /\| llama la misma mesa \| al final \| sí \| idéntico \|/);
  assert.doesNotMatch(redacta(), /Repetido a mano/);
});

// @ac AC-46.8
test('sin dato no es «ninguna» ni «sin liberar»: lo que la corrida no leyó se dice así', () => {
  const { llamadas, mesaLibre, ...sinLeer } = CORRIDA.mundo;
  const informe = redacta({ ...CORRIDA, mundo: sinLeer });
  assert.match(informe, /llamadas: no se leyó; pagos validados, 2; mesa: no se leyó\./);
  assert.match(redacta(), /llamadas: ninguna; pagos validados, 2; mesa liberada\./);
  assert.match(redacta({ ...CORRIDA, mundo: { ...CORRIDA.mundo, mesaLibre: false } }), /mesa \*\*sin liberar\*\*/);
  assert.match(redacta({ ...CORRIDA, mundo: { ...CORRIDA.mundo, sesiones: 0 } }), /mesa sin abrir/);
  assert.match(redacta({ ...CORRIDA, mundo: {} }), /entraron, no se leyó; comandas: no se leyó; llamadas: no se leyó; pagos validados, no se leyó; mesa: no se leyó\./);
});

// @ac AC-46.8
test('el informe dice lo que cambió en el menú, y aparte lo que comprobó después quien lo revisó', () => {
  const duena = { ...CORRIDA, personaje: 'duena-sin-tecnologia' };
  assert.match(redacta(duena), /cambió en el menú:\*\* no se leyó\./);
  assert.match(redacta({ ...duena, mundo: { ...CORRIDA.mundo, menu: [] } }), /cambió en el menú:\*\* nada\./);
  assert.match(redacta({ ...duena, mundo: { ...CORRIDA.mundo, menu: ['«A»: de $1.00 a $2.00', '«B»: agotado'] } }), /cambió en el menú:\*\* «A»: de \$1\.00 a \$2\.00; «B»: agotado\./);
  assert.doesNotMatch(redacta(), /cambió en el menú|Revisado después/);
  assert.match(redacta(CORRIDA, { ...JUICIO, enLaBase: 'una llamada atendida' }), /\*\*Revisado después por quien leyó la corrida:\*\* una llamada atendida/);
});

/**
 * Un servidor de juguete para la gente con guion. La mesa tuvo dos sesiones: una vieja sin nada y la última, cerrada,
 * con una llamada atendida. Con `abierta: false` nunca se abrió.
 */
function servidorDeJuguete({ abierta = true } = {}) {
  const menu = [['p1', 'Guacamole', '145.00', 't', 't'], ['p2', 'Tostadas', '98.00', 't', 't'], ['p3', 'Flan', '60.00', 't', 't'], ['p4', 'Agua', '30.00', 't', 't']];
  const sql = (consulta) => {
    if (consulta.includes('p.precio')) return menu.map((f) => f.join('|')).join('\n');
    if (consulta.startsWith('select m.id from mesa')) return 'mesa-1';
    if (consulta.startsWith('select id from sesion_grupal')) return consulta.includes('fin is null') || !abierta ? '' : 's0\ns1';
    if (consulta.includes("'s0'")) return consulta.startsWith('select fin is not null') ? 'f' : '';
    if (consulta.startsWith('select fin is not null')) return 't';
    if (consulta.includes('from llamada_mesero')) return 'l1|t';
    if (consulta.includes('from comanda')) return 'c1|servida';
    if (consulta.includes('from miembro_sesion')) return 'm1|t|t';
    throw new Error(`consulta sin respuesta: ${consulta}`);
  };
  return { sql, menu, mesas: () => [{ numero: 5, codigo: 'x' }], puerto: 1, origen: 'http://localhost:1' };
}

// @ac AC-46.8
test('todos los mundos resumen lo mismo y lo leen de la base', async () => {
  const tipos = [...new Set(Object.values(PERSONAJES).map((p) => p.mundo))];
  assert.equal(tipos.length, 3);
  for (const tipo of tipos) {
    const servidor = servidorDeJuguete();
    const gente = await genteDe(tipo, { servidor, codigo: 'x', decir: () => {}, ritmo: 1, entrar: async () => ({}) });
    const igual = gente.resumen();
    assert.deepEqual(
      { entraron: igual.entraron, comandas: igual.comandas, llamadas: igual.llamadas, pagosValidados: igual.pagosValidados, mesaLibre: igual.mesaLibre, sesiones: igual.sesiones, menu: igual.menu },
      { entraron: 1, comandas: ['servida'], llamadas: ['atendida'], pagosValidados: 1, mesaLibre: true, sesiones: 2, menu: [] },
      tipo,
    );
    servidor.menu[0][2] = '155.00';
    servidor.menu[1][3] = 'f';
    servidor.menu[2][4] = 'f';
    servidor.menu[3][1] = 'Agua de jamaica';
    servidor.menu.push(['p5', 'Churros', '70.00', 't', 't']);
    // El orden lo pone la consulta, que aquí no corre.
    const cambios = ['«Agua»: ahora se llama «Agua de jamaica»', '«Churros»: nuevo', '«Flan»: dado de baja', '«Guacamole»: de $145.00 a $155.00', '«Tostadas»: agotado'];
    assert.deepEqual([...gente.resumen().menu].sort(), cambios, tipo);

    const sinAbrir = await genteDe(tipo, { servidor: servidorDeJuguete({ abierta: false }), codigo: 'x', decir: () => {}, ritmo: 1, entrar: async () => ({}) });
    const { sesiones, mesaLibre, entraron, comandas, llamadas } = sinAbrir.resumen();
    assert.deepEqual({ sesiones, mesaLibre, entraron, comandas, llamadas }, { sesiones: 0, mesaLibre: true, entraron: 0, comandas: [], llamadas: [] }, tipo);
  }
});

// @ac AC-46.8
test('si el juicio nombra una medición y el archivo no está, no hay informe', () => {
  const dir = temporal();
  const carpeta = join(dir, 'informe');
  mkdirSync(carpeta);
  writeFileSync(join(carpeta, 'corrida.json'), JSON.stringify({ ...CORRIDA, personaje: 'duena-sin-tecnologia' }));
  writeFileSync(join(carpeta, 'juicio.json'), JSON.stringify({ ...JUICIO, repeticion: '../medido.json' }));
  for (const captura of ['02-duda.jpg', '02-paso.jpg', '03-final.jpg']) writeFileSync(join(carpeta, captura), 'x');
  const generar = () => spawnSync(process.execPath, [fileURLToPath(new URL('./informe.mjs', import.meta.url)), '-', `${carpeta}.md`], { encoding: 'utf8', timeout: 30_000 });
  const sin = generar();
  assert.notEqual(sin.status, 0);
  assert.match(sin.stderr, /Falta lo repetido: \.\.\/medido\.json/);
  assert.ok(!existsSync(`${carpeta}.md`));
  writeFileSync(join(dir, 'medido.json'), JSON.stringify(DE_LOS_CUATRO));
  assert.equal(generar().status, 0);
  assert.match(readFileSync(`${carpeta}.md`, 'utf8'), /\| la misma llave \| Entraron 2 de 4 \|/);
});

/** Lo que mide `repetir-cuatro.mjs`, de juguete. */
const DE_LOS_CUATRO = {
  commit: 'abc1234', fecha: '2026-01-02', ancho: 390, alto: 844, letraPct: 150,
  fases: [{ comensales: 2, fase: 'servida', listos: '0 de 2 listos', veLoQuePidio: false, vePrecio: true, ronda: 'Servida' }],
  cuentaCerrada: { aLaVista: ['Cerraste tu cuenta.'], diceComoSePaga: false },
  agregado: { salio: true, seFueMs: 2500, huecoPx: 157, despues: ['Ver mi orden'] },
  letra: [{ pantalla: 'Mi cuenta', comparados: 21, noCrecen: ['Consumo', 'Propina'] }],
  picante: { platillos: 22, conNivel: 0, conEtiqueta: 1 },
  entradas: [{ que: 'la misma llave', tarjeta: 'Entraron 2 de 4' }],
  pestana: [{ que: 'con una mesa abierta, «Turno»', pestanaMarcada: 'Turno', pantalla: 'el detalle de la mesa' }],
};

// @ac AC-46.8
test('de una medición para varios, cada informe lleva sólo lo de su personaje', () => {
  const de = (personaje) => redacta({ ...CORRIDA, personaje }, JUICIO, { repeticion: DE_LOS_CUATRO });
  const fila = /\| 2 \| servida \| 0 de 2 listos \| no \| sí \| Servida \|/;
  const prisa = de('comensal-con-prisa');
  assert.match(prisa, fila);
  assert.match(prisa, /2,500 ms después del toque ya no está; después sigue ocupando su sitio sin verse \(157 px de ancho\)/);
  assert.match(prisa, /¿Algún texto dice cómo o con quién se paga\?\*\* no/);
  assert.doesNotMatch(prisa, /al 150 %|Picante|tarjeta de la mesa|pestañas/);
  const mayor = de('comensal-mayor');
  assert.match(mayor, fila);
  assert.match(mayor, /\| Mi cuenta \| 21 \| 2 \| «Consumo» · «Propina» \|/);
  assert.match(mayor, /de 22 platillos, 0 con nivel y 1 con la etiqueta/);
  assert.doesNotMatch(mayor, /Agregado a tu orden|tarjeta de la mesa|pestañas/);
  const capitana = de('capitan-primer-dia');
  assert.match(capitana, /\| con una mesa abierta, «Turno» \| Turno \| el detalle de la mesa \|/);
  assert.doesNotMatch(capitana, /servida \||Entraron 2 de 4/);
  const duena = de('duena-sin-tecnologia');
  assert.match(duena, /\| la misma llave \| Entraron 2 de 4 \|/);
  assert.doesNotMatch(duena, /servida \||pestañas/);
  assert.throws(() => de('mesero-distraido'), /No hay nada repetido para mesero-distraido/);
});

// @ac AC-46.8
test('lo que costarían los demás sólo lo dice la corrida en que no se habían corrido', () => {
  assert.doesNotMatch(redacta(), /otros cuatro/);
  assert.match(redacta(CORRIDA, { ...JUICIO, otrosSinCorrer: true }), /Lo que costarían los otros cuatro \(supuesto\)/);
});
