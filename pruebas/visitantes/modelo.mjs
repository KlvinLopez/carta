/**
 * El visitante con modelo (T-4.68, AC-46.6): `claude -p` en una carpeta vacía, con el texto del personaje como único
 * encargo, **sin ninguna herramienta propia** (`--tools ""`) y con un solo servidor MCP, el del teléfono.
 *
 * No basta con pedirlo: el CLI añade cosas por su cuenta (medido con `api-de-mentira.mjs` en la 2.1.358: seis plugins
 * integrados, un bloque sobre la máquina, la fecha, el presupuesto y **el correo de la cuenta**, que sale de la carpeta
 * de configuración). Por eso el visitante corre con una carpeta de configuración suya y vacía, y **cada petición se
 * revisa**: el CLI deja sus cuerpos (nunca las cabeceras) en una carpeta temporal y, si la primera lleva algo más que
 * el personaje, las acciones y la primera frase, se corta. Esos cuerpos traen capturas sin tapar: se borran al acabar.
 *
 * No lee ni toca credenciales: el CLI entra como entra en esta máquina.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { NOMBRE } from './mcp.mjs';

export const MODELO = 'claude-sonnet-5-6';
export const ESFUERZO = 'medium'; // [supuesto] el de una persona que no le da muchas vueltas
export const PLAZO_MS = 30 * 60_000; // [supuesto]
/** Respuestas del modelo antes de cortarlo: el tope de acciones no cuenta las dudas ni lo que sólo dice. [supuesto] */
export const RESPUESTAS_MAX = 160;
/** Cuánto más que el plazo espera el vigía: el corte de quien lanza, que dice por qué, va primero. [supuesto] */
export const MARGEN_DEL_VIGIA_MS = 5000;
const VIGIA = fileURLToPath(new URL('./vigia.mjs', import.meta.url));

const SENALES = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 };
/**
 * Salir de verdad con estas señales, para que corran los `exit` que matan al visitante y al servidor. Sin esto Node no
 * sale: Playwright las atiende para cerrar su navegador y con `SIGHUP` y `SIGTERM` el proceso sigue. Devuelve cómo quitarlo.
 */
export function salirConSenales() {
  const puestas = Object.entries(SENALES).map(([senal, numero]) => {
    const salir = () => process.exit(128 + numero);
    process.on(senal, salir);
    return [senal, salir];
  });
  return () => puestas.forEach(([senal, salir]) => process.off(senal, salir));
}

/** Lo que de la sesión que lanza no debe llegar al visitante: carpetas y memorias con contexto, identidad y canales. */
export const QUITAR_DEL_ENTORNO = [
  'CLAUDECODE', 'CLAUDE_ADDITIONAL_DIRECTORIES', 'CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD', 'CLAUDE_CODE_USER_EMAIL',
  'CCR_SESSION_ACCOUNT_EMAIL', 'CCR_SETTINGS_JSON_OVERLAY',
  'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_REMOTE_SESSION_ID', 'CLAUDE_CODE_CHILD_NOTES_DIR',
  'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_SYNC_SKILLS', 'CLAUDE_CODE_SYNC_PLUGINS',
  'CLAUDE_CODE_SYNC_SESSION_REFS', 'CLAUDE_EFFORT', 'CLAUDE_CODE_DEBUG', 'CLAUDE_CODE_TEE_SDK_STDOUT', 'CLAUDE_CODE_DIAGNOSTICS_FILE',
  'CLAUDE_CODE_REQUIRED_PLUGINS_HOLD', 'CLAUDE_CODE_BG_TASKS_REPORT_RUNNING', 'CLAUDE_CODE_SESSION_ATTENDED',
];

/** El entorno del visitante. `config` y `crudos` son carpetas nuevas: su configuración y las peticiones a revisar. */
export function entornoAislado(base, { config, crudos }) {
  const env = { ...base };
  for (const nombre of QUITAR_DEL_ENTORNO) delete env[nombre];
  return {
    ...env,
    CLAUDE_CONFIG_DIR: config,
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_DISABLE_ENVIRONMENT_INFO: '1',
    CLAUDE_CODE_DISABLE_CURRENT_DATE: '1',
    // Sin «Message Threads»: hablando con la API de verdad, el CLI manda tras la primera petición sólo lo nuevo, y lo que
    // no se manda entero no se puede revisar (en la primera corrida quedaron 26 de 27 sin mirar).
    CLAUDE_CODE_TETHER_LIVE: '0',
    // Sin los «adjuntos» que el CLI mete solo: tras cinco respuestas sin texto añadía un «system» que el visitante lee.
    CLAUDE_CODE_DISABLE_ATTACHMENTS: '1',
    // Sin marcas remotas: con ellas lo que recibe un visitante puede cambiar de un día a otro sin cambiar la versión.
    DISABLE_GROWTHBOOK: '1',
    CLAUDE_CODE_ENABLE_TELEMETRY: '1',
    OTEL_LOG_RAW_API_BODIES: `file:${crudos}`,
    OTEL_LOGS_EXPORTER: 'none',
    OTEL_METRICS_EXPORTER: 'none',
  };
}

/**
 * Los plugins que el CLI trae encendidos aun sin ajustes (medido: uno lee `AGENTS.md`). Uno nuevo en otra versión no
 * está aquí y `revisarArranque` corta antes de la primera petición.
 */
const PLUGINS_INTEGRADOS = [
  'agents-md', 'btw', 'buddy', 'claude-test', 'diff', 'easel', 'example-prompts', 'flag', 'flag-gate', 'hipaa-default', 'keep-awake',
  'mermaid', 'mods-guide', 'plan', 'plugin-authoring', 'privacy', 'promos', 'responsive-mode', 'sec-default', 'telemetry',
  'terminal-progress', 'tips', 'title-mark', 'verbs', 'you-should-know',
];
export const AJUSTES = { autoMemoryEnabled: false, enabledPlugins: Object.fromEntries(PLUGINS_INTEGRADOS.map((n) => [`cc-plugin-${n}@builtin`, false])) };

export function argumentos({ sistema, primero, mcpUrl, modelo = MODELO, esfuerzo = ESFUERZO, respuestasMax = RESPUESTAS_MAX }) {
  return [
    '-p', primero,
    '--model', modelo,
    '--effort', esfuerzo,
    // El propio CLI se detiene aunque nadie lo mire. Uno más que el corte de `correrModelo`, que dice por qué.
    '--max-turns', String(respuestasMax + 1),
    '--system-prompt', sistema,
    '--tools', '',
    '--mcp-config', JSON.stringify({ mcpServers: { [NOMBRE]: { type: 'http', url: mcpUrl } } }),
    '--strict-mcp-config',
    '--setting-sources', '',
    '--settings', JSON.stringify(AJUSTES),
    '--disable-slash-commands',
    '--no-session-persistence',
    '--no-chrome',
    '--permission-mode', 'dontAsk',
    '--permission-prompts', 'none',
    '--allowedTools', `mcp__${NOMBRE}`,
    '--output-format', 'stream-json',
    '--verbose',
  ];
}

const tokensDe = (u = {}) => (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);

/**
 * Qué hay de malo en lo que anuncia el CLI al arrancar, o `null`: las herramientas son exactamente las del teléfono, el
 * único servidor es el suyo y está conectado, y no carga plugins ni habilidades.
 */
export function revisarArranque(inicio, esperadas) {
  const hay = [...(inicio.tools ?? [])].sort();
  if (JSON.stringify(hay) !== JSON.stringify([...esperadas].sort())) return `las herramientas no son las del teléfono: ${hay.join(', ') || 'ninguna'}`;
  const servidores = (inicio.mcp_servers ?? []).map((s) => `${s.name}:${s.status}`);
  if (servidores.join() !== `${NOMBRE}:connected`) return `los servidores no son sólo el teléfono, conectado: ${servidores.join(', ') || 'ninguno'}`;
  if ((inicio.plugins ?? []).length > 0) return `cargó plugins: ${inicio.plugins.map((p) => p.name ?? p).join(', ')}`;
  if ((inicio.skills ?? []).length > 0) return `cargó habilidades: ${inicio.skills.join(', ')}`;
  return null;
}

/** Lo único que el CLI pone en `system` además del encargo: su cabecera de cobro y su frase de identidad. */
const DEL_CLI = [
  /^x-anthropic-billing-header: /,
  /^You are a Claude agent, built on Anthropic's Claude Agent SDK\.$/,
  /^You are Claude Code, Anthropic's official CLI for Claude(, running within the Claude Agent SDK)?\.$/,
];
/** Una herramienta de relleno del CLI, que no hace nada («never call this tool»). */
const RELLENO = 'DeferredToolPlaceholder';

const textos = (contenido) => (typeof contenido === 'string' ? [contenido] : (contenido ?? []).filter((b) => b.type === 'text').map((b) => b.text));
const letras = (contenido) => textos(contenido).reduce((n, t) => n + String(t ?? '').length, 0);

/**
 * Lo que una petición lleva **además** de lo que el visitante debe saber, como lista de frases (vacía si nada). Lo suyo
 * es: el encargo (`sistema`), la primera frase (`primero`), las acciones del teléfono, lo que él dijo e hizo y lo que el
 * teléfono le contestó. Nunca devuelve el contenido ajeno: sólo dónde estaba (bloque o mensaje) y cuántas letras tenía.
 */
export function ajenoEnPeticion(cuerpo, { sistema, primero, esperadas }) {
  const ajeno = [];
  const system = typeof cuerpo.system === 'string' ? [cuerpo.system] : (cuerpo.system ?? []).map((b) => b.text);
  if (!system.includes(sistema)) ajeno.push('el encargo no es el del personaje');
  system.forEach((t, i) => {
    if (t !== sistema && !DEL_CLI.some((forma) => forma.test(t))) ajeno.push(`texto de más en el encargo (bloque ${i + 1}, ${letras(t)} letras)`);
  });

  const nombres = (cuerpo.tools ?? []).map((t) => t.name).filter((n) => n !== RELLENO);
  if (JSON.stringify([...nombres].sort()) !== JSON.stringify([...esperadas].sort())) ajeno.push(`herramientas de más o de menos: ${nombres.join(', ')}`);

  const [inicial, ...resto] = cuerpo.messages ?? [];
  const delPrimero = textos(inicial?.content);
  if (inicial?.role !== 'user' || delPrimero.length !== 1 || delPrimero[0] !== primero) ajeno.push(`el primer mensaje no es sólo la primera frase (mensaje 1, ${letras(inicial?.content)} letras)`);
  resto.forEach((mensaje, i) => {
    const donde = (contenido) => `(mensaje ${i + 2}, ${letras(contenido)} letras)`;
    if (mensaje.role === 'assistant') return;
    // El CLI repite el esfuerzo en un mensaje «system» sin contenido: el modelo no lee nada en él.
    if (mensaje.role === 'system' && (mensaje.content ?? []).length === 0) return;
    if (mensaje.role !== 'user') {
      ajeno.push(`un mensaje «${mensaje.role}» que no es del teléfono ${donde(mensaje.content)}`);
      return;
    }
    for (const bloque of Array.isArray(mensaje.content) ? mensaje.content : [{ type: 'text', text: mensaje.content }]) {
      if (bloque.type !== 'tool_result') ajeno.push(`texto que no vino del teléfono ${donde([bloque])}`);
      else if (textos(bloque.content).some((t) => t.includes('<system-reminder>'))) ajeno.push(`un recordatorio metido en lo que contestó el teléfono ${donde(bloque.content)}`);
    }
  });
  return [...new Set(ajeno)];
}

/** Una petición que sólo lleva lo nuevo de la conversación («thread»): no dice todo lo que el modelo lee. */
const esIncremento = (cuerpo) => cuerpo.thread?.type === 'continue';

/**
 * Una petición se sabe revisar si lleva las acciones del teléfono y la conversación entera. La que no, **no se da por
 * buena**: se cuenta aparte.
 */
export const esDelVisitante = (cuerpo) => !cuerpo.ilegible && !esIncremento(cuerpo) && (cuerpo.tools ?? []).some((t) => t.name.startsWith(`mcp__${NOMBRE}__`));

/** La forma de una petición que no se pudo revisar, **sin nada de su contenido**: para saber qué era. */
export function formaDe(cuerpo) {
  if (cuerpo.ilegible) return { ilegible: true };
  const bloques = (cuerpo.messages ?? []).flatMap((m) => (Array.isArray(m.content) ? m.content.map((b) => `${m.role}:${b.type}`) : [`${m.role}:texto`]));
  const cuenta = {};
  for (const b of bloques) cuenta[b] = (cuenta[b] ?? 0) + 1;
  return { claves: Object.keys(cuerpo).sort(), herramientas: cuerpo.tools?.length ?? null, mensajes: cuerpo.messages?.length ?? null, bloques: cuenta };
}

/** `{ peticiones, sinRevisar, ajeno }` de todo lo que el CLI dejó escrito. Cada cosa ajena, con la primera petición que la trajo. */
export function revisar(todas, esperado) {
  const desde = new Map();
  let peticiones = 0;
  todas.forEach((cuerpo, i) => {
    if (!esDelVisitante(cuerpo)) return;
    peticiones += 1;
    for (const frase of ajenoEnPeticion(cuerpo, esperado)) if (!desde.has(frase)) desde.set(frase, i + 1);
  });
  return {
    peticiones,
    sinRevisar: todas.filter((p) => !esDelVisitante(p)).map(formaDe),
    ajeno: [...desde].map(([frase, numero]) => `petición ${numero}: ${frase}`),
  };
}

/** Qué obliga a cortar en cuanto se escribe una petición, o `null`: seguir sería pagar una corrida que se va a tirar. */
function malaEnVivo(cuerpo, numero, esperado) {
  if (esIncremento(cuerpo)) return 'el CLI mandó sólo lo nuevo de la conversación: no se puede revisar';
  if (!esDelVisitante(cuerpo)) return `la petición ${numero} no se puede revisar`;
  const de = ajenoEnPeticion(cuerpo, esperado);
  return de.length ? `llegó al visitante algo de fuera en la petición ${numero}: ${de.join('; ')}` : null;
}

/** Los archivos de petición que el CLI dejó en `carpeta`, del más viejo al más nuevo. */
function archivosDe(carpeta) {
  let nombres = [];
  try {
    nombres = readdirSync(carpeta, { recursive: true }).filter((n) => String(n).endsWith('.request.json'));
  } catch {
    return [];
  }
  return nombres.map((n) => join(carpeta, String(n))).sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
}

/** El cuerpo de una petición, o `{ ilegible: true }` si está a medio escribir o rota: no desaparece de la cuenta. */
function leer(ruta) {
  try {
    const cuerpo = JSON.parse(readFileSync(ruta, 'utf8'));
    return cuerpo && typeof cuerpo === 'object' ? cuerpo : { ilegible: true };
  } catch {
    return { ilegible: true };
  }
}

/** Todas las peticiones de `carpeta`, de la más vieja a la más nueva. */
export const peticionesDe = (carpeta) => archivosDe(carpeta).map(leer);

/**
 * Para mirarlas mientras el visitante corre: cada llamada devuelve sólo las nuevas, `{ numero, cuerpo }`. Cada una se lee
 * **una vez** (con las capturas crecen); la que está a medio escribir no cuenta como vista y se vuelve a intentar.
 */
export function lectorDePeticiones(carpeta) {
  const vistas = new Set();
  return () =>
    archivosDe(carpeta).flatMap((ruta, i) => {
      if (vistas.has(ruta)) return [];
      const cuerpo = leer(ruta);
      if (cuerpo.ilegible) return [];
      vistas.add(ruta);
      return [{ numero: i + 1, cuerpo }];
    });
}

/**
 * Corre al visitante. Devuelve `{ consumo, segundos, turnos, salida, primeraPeticion, revision, dicho, corte }`: `corte`
 * dice por qué se detuvo a la fuerza (`null` si acabó solo) y `revision`, cuántas peticiones se miraron y qué llevaban
 * de más. `entorno` y `programa` son para la prueba.
 *
 * El CLI corre bajo `vigia.mjs`, en su propio grupo: si este proceso muere o se cuelga, no sigue solo.
 */
export async function correrModelo({ sistema, primero, mcp, modelo, esfuerzo, entorno = process.env, programa = 'claude', plazoMs = PLAZO_MS, respuestasMax = RESPUESTAS_MAX }) {
  const trabajo = mkdtempSync(join(tmpdir(), 'telefono-'));
  const [carpeta, config, crudos] = ['vacia', 'config', 'peticiones'].map((n) => {
    mkdirSync(join(trabajo, n), { mode: 0o700 });
    return join(trabajo, n);
  });
  const esperado = { sistema, primero, esperadas: mcp.nombres };
  const inicio = Date.now();
  const delCli = argumentos({ sistema, primero, mcpUrl: mcp.url, modelo, esfuerzo, respuestasMax });
  const hijo = spawn(process.execPath, [VIGIA, String(process.pid), String(plazoMs + MARGEN_DEL_VIGIA_MS), trabajo, programa, ...delCli], {
    cwd: carpeta,
    env: entornoAislado(entorno, { config, crudos }),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  const matar = () => {
    try {
      process.kill(-hijo.pid, 'SIGKILL');
    } catch {
      // ya no está
    }
  };
  const alSalir = () => {
    matar();
    rmSync(trabajo, { recursive: true, force: true });
  };
  process.once('exit', alSalir);
  const quitarSenales = salirConSenales();
  let corte = null;
  const cortar = (porque) => {
    corte ??= porque;
    matar();
  };
  const reloj = setTimeout(() => cortar(`pasó de ${plazoMs / 60_000} min`), plazoMs);

  const dicho = [];
  const nuevas = lectorDePeticiones(crudos);
  let resultado = null;
  let arranco = false;
  const porMensaje = new Map();
  const respuestas = new Set(); // los mensajes que dijo el modelo; los «<synthetic>» los escribe el CLI sin preguntarle
  const lineas = createInterface({ input: hijo.stdout });
  lineas.on('line', (linea) => {
    let evento;
    try {
      evento = JSON.parse(linea);
    } catch {
      return;
    }
    if (evento.type === 'system' && evento.subtype === 'init') {
      arranco = true;
      const mal = revisarArranque(evento, mcp.nombres);
      if (mal) cortar(mal);
    } else if (evento.type === 'assistant') {
      const { id, usage, content, model } = evento.message ?? {};
      if (usage) porMensaje.set(id, usage);
      if (model !== '<synthetic>') respuestas.add(id);
      if (!arranco) cortar('el CLI no anunció con qué arrancaba');
      // Cada petición se mira al escribirse: algo de fuera, o algo que no se puede revisar, corta ahí mismo.
      for (const { numero, cuerpo } of nuevas()) {
        const mala = malaEnVivo(cuerpo, numero, esperado);
        if (mala) cortar(mala);
      }
      if (respuestas.size > respuestasMax) cortar(`pasó de ${respuestasMax} respuestas`);
      for (const bloque of content ?? []) if (bloque.type === 'text' && bloque.text.trim()) dicho.push(bloque.text.trim());
    } else if (evento.type === 'result') {
      resultado = evento;
    }
  });
  let errores = '';
  hijo.stderr.on('data', (t) => (errores = (errores + t).slice(-2000)));

  let revision;
  try {
    const codigo = await new Promise((listo) => {
      hijo.on('error', (e) => {
        errores += e.message;
        listo(-1);
      });
      hijo.on('close', listo);
    });
    revision = revisar(peticionesDe(crudos), esperado);
    if (!corte && (codigo !== 0 || resultado?.is_error)) {
      const porque = String(resultado?.result ?? errores).trim().split('\n').slice(-5).join(' · ').slice(0, 600);
      corte = `el CLI salió con ${codigo}: ${porque}`;
    }
    // Sin haber podido mirar lo que se mandó no se puede decir que el visitante no vio nada más.
    if (!corte && revision.peticiones === 0) corte = 'el CLI no dejó las peticiones: no se pudo revisar lo que recibió';
    if (!corte && revision.ajeno.length) corte = `llegó al visitante algo de fuera: ${revision.ajeno.join('; ')}`;
    if (!corte && revision.sinRevisar.length) corte = `${revision.sinRevisar.length} peticiones no se pudieron revisar: la corrida acabó, pero no está comprobado qué recibió`;
    // Cada respuesta salió de una petición: si hay menos revisadas, alguna no quedó escrita.
    if (!corte && revision.peticiones < respuestas.size) corte = `hubo ${respuestas.size} respuestas y sólo ${revision.peticiones} peticiones revisadas: no está comprobado qué recibió`;
  } finally {
    clearTimeout(reloj);
    quitarSenales();
    matar(); // nada del grupo sobrevive a la corrida
    process.off('exit', alSalir);
    rmSync(trabajo, { recursive: true, force: true });
  }

  const usos = [...porMensaje.values()];
  return {
    consumo: consumoDe(resultado, porMensaje),
    segundos: Math.round((Date.now() - inicio) / 1000),
    turnos: resultado?.num_turns ?? null,
    salida: resultado?.subtype ?? null,
    primeraPeticion: usos.length ? tokensDe(usos[0]) : null,
    revision,
    dicho,
    corte,
  };
}

/** Lo que gastó, según el propio CLI. El costo es su estimación a precio de lista, no una factura. */
export function consumoDe(resultado, porMensaje = new Map()) {
  const porModelo = resultado?.modelUsage ?? {};
  const modelos = Object.keys(porModelo);
  if (modelos.length > 0) {
    const suma = (campo) => modelos.reduce((n, m) => n + (porModelo[m][campo] ?? 0), 0);
    return {
      entrada: suma('inputTokens'),
      salida: suma('outputTokens'),
      cacheLeida: suma('cacheReadInputTokens'),
      cacheEscrita: suma('cacheCreationInputTokens'),
      usd: resultado.total_cost_usd ?? suma('costUSD'),
      modelos,
      de: 'resultado',
    };
  }
  // Cortado antes del resultado: lo que dijo cada respuesta (la salida puede quedar corta).
  const usos = [...porMensaje.values()];
  const suma = (campo) => usos.reduce((n, u) => n + (u[campo] ?? 0), 0);
  return { entrada: suma('input_tokens'), salida: suma('output_tokens'), cacheLeida: suma('cache_read_input_tokens'), cacheEscrita: suma('cache_creation_input_tokens'), usd: null, modelos: [], de: 'mensajes' };
}
