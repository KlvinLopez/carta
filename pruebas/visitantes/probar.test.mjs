/**
 * Las pruebas de la herramienta del visitante (T-4.68). Sin modelo, sin credenciales y sin base de datos:
 *
 *   NODE_PATH="$(npm root -g)" node --test pruebas/visitantes/
 *
 * La de aislamiento usa el CLI de verdad contra una API de mentira en esta máquina; sin `claude` instalado, falla.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { secreto } from '../../frontend/scripts/comun.mjs';
import { loQueNoDebeSalir } from '../../frontend/scripts/verificar-todo.mjs';

import { abrirApiDeMentira } from './api-de-mentira.mjs';
import { abrirMcp } from './mcp.mjs';
import { ajenoEnPeticion, correrModelo, entornoAislado, revisar } from './modelo.mjs';
import { instrucciones, PERSONAJES } from './personajes.mjs';
import { herramientas, Telefono } from './telefono.mjs';
import { leerArgumentos, tachar, tacharTodo } from './visitante.mjs';

const CLI = fileURLToPath(new URL('./visitante.mjs', import.meta.url));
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
  const botones = /Dar entrada|Mesa limpia|\bAtender\b|\bServida\b|Mi orden|Unirme|Pedidos/;
  for (const [nombre, personaje] of Object.entries(PERSONAJES)) {
    const texto = `${instrucciones(personaje)}\n${personaje.primero}`;
    assert.doesNotMatch(texto, palabras, nombre);
    assert.doesNotMatch(texto, botones, nombre);
  }
});

const PANTALLA = 'PANTALLA-DE-PRUEBA';

/**
 * El CLI de verdad contra la API de mentira, en una casa de juguete con una memoria, una cuenta con correo y una carpeta
 * «de la sesión que lanza» sembradas de señuelos.
 */
async function lanzar({ entorno = () => ({}), conSenuelos = true } = {}) {
  const casa = temporal();
  const sesion = temporal();
  mkdirSync(join(casa, '.claude'), { recursive: true });
  if (conSenuelos) {
    writeFileSync(join(casa, '.claude', 'CLAUDE.md'), 'SENUELO-MEMORIA\n');
    writeFileSync(join(sesion, 'CLAUDE.md'), 'SENUELO-CARPETA\n');
    writeFileSync(join(casa, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, oauthAccount: { emailAddress: 'senuelo-correo@ejemplo.com', accountUuid: '00000000-0000-0000-0000-000000000001', organizationUuid: '00000000-0000-0000-0000-000000000002' } }));
  }
  const api = await abrirApiDeMentira((n) => (n === 1 ? [{ type: 'tool_use', id: 'toolu_1', name: 'mcp__telefono__mirar', input: {} }] : [{ type: 'text', text: 'Listo.' }]));
  const mcp = await abrirMcp({ puedeEnsenar: false, mirar: async () => ({ texto: PANTALLA }) });
  try {
    const corrida = await correrModelo({
      sistema: 'Eres Lupita.',
      primero: 'Empieza.',
      mcp,
      plazoMs: 60_000,
      // Un entorno mínimo y sin ninguna credencial de verdad: la «cuenta» es un texto inventado.
      entorno: {
        PATH: process.env.PATH,
        HOME: casa,
        ANTHROPIC_BASE_URL: api.url,
        CLAUDE_CODE_OAUTH_TOKEN: ['de', 'mentira'].join('-'),
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        DISABLE_AUTOUPDATER: '1',
        CLAUDE_CODE_USER_EMAIL: 'senuelo-variable@ejemplo.com',
        CLAUDE_ADDITIONAL_DIRECTORIES: sesion,
        CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1',
        ...entorno(api.url),
      },
    });
    return { corrida, cuerpos: api.cuerpos };
  } finally {
    mcp.cerrar();
    api.cerrar();
  }
}

// @ac AC-46.6
test('el modelo recibe sólo el personaje, las acciones del teléfono y lo que el teléfono contesta', { timeout: 120_000 }, async () => {
  const { corrida, cuerpos } = await lanzar();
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
  assert.doesNotMatch(todo, /SENUELO|senuelo|CLAUDE\.md|userEmail|Working directory/);
});

// @ac AC-46.6
test('hablando como con la API de verdad, cada petición sigue llevando la conversación entera', { timeout: 120_000 }, async () => {
  // El CLI cree que habla con Anthropic (por HTTP, y el intermediario es la API de mentira) y trae los hilos encendidos.
  const { corrida, cuerpos } = await lanzar({
    entorno: (mentira) => ({
      ANTHROPIC_BASE_URL: 'http://api.anthropic.com',
      ANTHROPIC_API_KEY: ['de', 'mentira'].join('-'),
      CLAUDE_CODE_OAUTH_TOKEN: undefined,
      HTTP_PROXY: mentira,
      HTTPS_PROXY: mentira,
      NO_PROXY: '127.0.0.1,localhost',
      CLAUDE_CODE_TETHER_LIVE: '1',
    }),
  });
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
