#!/usr/bin/env node
/**
 * Los avisos al teléfono de la dueña en Android (T-4.100; P22 parte C, AC-45.8): Chrome de verdad, el servicio de push de
 * Google de verdad y Carta firmando con una llave de esta corrida. La dueña entra a su panel en el teléfono, activa los
 * avisos y, desde otra computadora, se manda una de prueba con el teléfono en uso, bloqueado, con Chrome cerrado y dormido.
 *
 * `PASOS=reposo` no le ordena dormirse: lo deja bloqueado y sin cargador, sin tocarlo, y mide cuánto espera cada aviso.
 *
 * `ROTO=1` es el control: el mismo guion con un worker que recibe el aviso y no lo enseña. Tiene que salir en rojo.
 */
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { decir, esperar, esperarA, levantar, PRODUCTO, SALIDA } from './entorno.mjs';
import { entrarAlPanel } from './duena.mjs';
import { agrandarRegistro, guardarRegistro, vigilarGoogle } from './sistema.mjs';
import { abrirTelefono, pasosDe } from './telefono.mjs';

const ROTO = process.env.ROTO === '1';
const VUELTAS = Number(process.env.VUELTAS ?? '5');
const PLAZO_MS = 60_000;
/** Lo que Google guarda un aviso de Carta (`VIDA_DE_UN_AVISO_S`): en ese tiempo llega o caduca. */
const VIDA_MS = 240_000;
const PASOS = (process.env.PASOS || 'uso,bloqueado,cerrado,ligero,dormido,sin-limite,salir').split(',');

/** El build de siempre o, para el control, uno cuyo worker no enseña nada. */
function build() {
  const dist = join(PRODUCTO, 'frontend', 'dist');
  if (!ROTO) return dist;
  const copia = join(SALIDA, 'dist-roto');
  cpSync(dist, copia, { recursive: true });
  const worker = join(copia, 'admin', 'avisos', 'sw.js');
  const texto = readFileSync(worker, 'utf8');
  if (!texto.includes('.showNotification(')) throw new Error('El worker ya no llama a showNotification: el control no sirve.');
  writeFileSync(worker, texto.replaceAll('.showNotification(', '.getNotifications('));
  return copia;
}

const { frente, servidor, duena, apagar } = await levantar({ duena: true, avisos: true, dist: build() });
if (ROTO) rmSync(join(SALIDA, 'dist-roto'), { recursive: true, force: true });
let telefono;
let cambioGoogle = null;
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);
const resultados = [];
const comprobar = (nombre, bien, detalle = '') => {
  resultados.push({ nombre, bien, detalle });
  decir(`  ${bien ? '✓' : '✗'} ${nombre}${detalle ? `: ${detalle}` : ''}`);
};

/**
 * Manda una de prueba desde «la computadora» y mide cuánto tarda en estar puesta en el teléfono. Cada una sustituye a la
 * anterior (misma etiqueta), así que lo que se espera es que el sistema anote otra hora, no que haya un aviso cualquiera.
 */
async function mandar(rid, id, plazo = PLAZO_MS) {
  // El tope de pruebas por hora es del producto y aquí estorba: se vacía el contador entre envío y envío.
  servidor.sql(`update intento_aviso set en = en - interval '2 hours'`);
  const antes = await telefono.marcaDelAviso(/^Prueba/);
  const r = await duena('POST', `/avisos/${rid}/telefonos/${id}/prueba`);
  const en = Date.now();
  const enviado = new Date(en).toISOString(); // la hora en que salió, UTC como la del registro del teléfono
  if (r.estado !== 200 && r.estado !== 201) return { salio: `HTTP ${r.estado} ${r.datos?.error?.codigo ?? ''}`, ms: null, enviado };
  while (Date.now() - en < plazo) {
    const ahora = await telefono.marcaDelAviso(/^Prueba/);
    if (ahora && ahora !== antes) return { salio: r.datos.salio, ms: Date.now() - en, enviado };
    await esperar(150);
  }
  return { salio: r.datos.salio, ms: null, enviado };
}
/**
 * El teléfono bloqueado y sin cargador, como en la bolsa o sobre la barra, y un aviso cada dos minutos. A los pocos minutos
 * Android entra solo en su sueño ligero y sólo abre ventanas de vez en cuando; a la media hora, si nadie lo mueve, en el
 * profundo. Los avisos comparten etiqueta: cuando el sistema anota una hora nueva, llegó el último que se mandó hasta ahí.
 */
async function reposo(rid, id) {
  const [cada, minutos] = [120_000, Number(process.env.MINUTOS_DE_REPOSO ?? '42')];
  await telefono.bloquear();
  await telefono.orden('dumpsys battery unplug');
  writeFileSync(join(SALIDA, 'reposo-ajustes.txt'), (await telefono.orden('dumpsys deviceidle')).split('\n').filter((l) => /=\+?\d|mState|mLight/.test(l)).join('\n'));
  const inicio = Date.now();
  const minuto = () => `${((Date.now() - inicio) / 60_000).toFixed(1)} min`;
  const avisos = [];
  let [marca, sueno, turno] = [await telefono.marcaDelAviso(/^Prueba/), '', 0];
  while (Date.now() - inicio < minutos * 60_000) {
    if (Date.now() - inicio >= turno * cada && turno * cada < (minutos - 4) * 60_000) {
      servidor.sql(`update intento_aviso set en = en - interval '2 hours'`);
      const r = await duena('POST', `/avisos/${rid}/telefonos/${id}/prueba`);
      avisos.push({ minuto: (Date.now() - inicio) / 60_000, en: Date.now(), salio: r.datos?.salio ?? `HTTP ${r.estado}`, sueno, ms: null });
      turno += 1;
    }
    const ahora = (await telefono.orden('dumpsys deviceidle get light; dumpsys deviceidle get deep')).trim().split(/\s+/).join('/');
    if (ahora !== sueno) decir(`  ${minuto()} · Android (ligero/profundo): ${ahora}`);
    sueno = ahora;
    const otra = await telefono.marcaDelAviso(/^Prueba/);
    if (otra && otra !== marca) {
      const nuevos = avisos.filter((a) => a.ms === null);
      for (const a of nuevos) a.ms = Date.now() - a.en;
      decir(`  ${minuto()} · llega: ${nuevos.map((a) => `el del minuto ${a.minuto.toFixed(0)}, ${(a.ms / 1000).toFixed(0)} s`).join('; ')}`);
      marca = otra;
    }
    await esperar(1500);
  }
  await telefono.orden('dumpsys battery reset');
  writeFileSync(join(SALIDA, 'reposo.json'), JSON.stringify({ avisos }, null, 1));
  const tarde = avisos.filter((a) => a.ms === null || a.ms > 240_000).length;
  const espera = Math.max(...avisos.map((a) => a.ms ?? 0)) / 60_000;
  comprobar(`bloqueado y sin tocarlo ${minutos} minutos: cada aviso llega en menos de 4 minutos`, tarde === 0, `${avisos.length - tarde} de ${avisos.length} a tiempo; el que más esperó, ${espera.toFixed(1)} min${avisos.some((a) => a.ms === null) ? '; alguno no llegó' : ''}`);
  await telefono.desbloquear();
}
/** Quitarle a Chrome el límite de batería, tocando los Ajustes como una persona. Android lo confirma en su lista. */
async function quitarLimite() {
  await telefono.orden('am start -W -a android.settings.APPLICATION_DETAILS_SETTINGS -d package:com.android.chrome');
  const tocar = async (texto, nombre) => {
    for (let vez = 0; ; vez += 1) {
      const n = await telefono.verEnPantalla((x) => texto.test(x.texto || x.descripcion), { plazo: 5000, que: nombre }).catch((e) => (vez === 3 ? Promise.reject(e) : null));
      if (n) {
        await telefono.tocarEn((n.x1 + n.x2) / 2, (n.y1 + n.y2) / 2);
        await esperar(1500);
        return foto(`ajustes-${nombre}`);
      }
      const { ancho, alto } = await telefono.medidas();
      await telefono.orden(`input swipe ${ancho / 2} ${alto * 0.7} ${ancho / 2} ${alto * 0.35} 400`);
      await esperar(800);
    }
  };
  await foto('ajustes-de-chrome');
  await tocar(/^(App battery usage|Battery|Uso de batería.*|Batería)$/i, 'bateria');
  const directo = /^(Unrestricted|Sin restricciones)$/i;
  if (!(await telefono.pantalla()).some((n) => directo.test(n.texto))) await tocar(/^(Allow background usage|Permitir (el )?uso en segundo plano)$/i, 'segundo-plano');
  await tocar(directo, 'sin-restricciones');
  return (await telefono.orden('dumpsys deviceidle whitelist')).includes('user,com.android.chrome');
}
const enSegundos = (lista) => lista.map((r) => (r.ms === null ? 'no llegó' : `${(r.ms / 1000).toFixed(1)} s`)).join(' · ');

try {
  telefono = await paso('Chrome abierto', () => abrirTelefono(frente));
  await agrandarRegistro(telefono);
  cambioGoogle = await vigilarGoogle(telefono);
  await paso('la dueña entra a su panel con el enlace de su correo', () => entrarAlPanel(telefono, frente));
  await foto('panel');
  const rid = servidor.sql(`select id from restaurante where slug = 'la-ceiba'`);

  await paso('Ajustes → Avisos → «Activar en este teléfono» → Permitir', async () => {
    await telefono.abrir(`${frente.panel}/admin/ajustes#avisos`);
    await telefono.tocar({ boton: 'Activar en este teléfono' }, { plazo: 40_000 });
    // Primero pregunta Chrome y, desde Android 13, después pregunta el sistema.
    for (let vez = 0; vez < 2; vez += 1) {
      const permitir = await telefono.verEnPantalla((n) => /^(Permitir|Allow)$/i.test(n.texto) && !/WebView/.test(n.clase), { plazo: vez ? 5000 : 15_000, que: '«Permitir»' }).catch((e) => (vez ? null : Promise.reject(e)));
      if (!permitir) break;
      if (vez === 0) await foto('permiso');
      await telefono.tocarEn((permitir.x1 + permitir.x2) / 2, (permitir.y1 + permitir.y2) / 2);
      await esperar(1200);
    }
  });
  // La de prueba tiene un minuto para llegar. Si no, el panel dice «Prueba otra vez»: se hace, como la haría la dueña, y se cuenta.
  let intentos = 1;
  const activado = await paso('el teléfono confirma', async () => {
    const listo = { texto: 'Activado. Este teléfono ya recibe tus avisos.' };
    for (; ; intentos += 1) {
      await esperarA(async () => (await telefono.hay(listo)) || (await telefono.hay({ texto: 'No nos llegó la confirmación' })), { plazo: 90_000 });
      if (await telefono.hay(listo)) return true;
      if (intentos === 3) return false;
      await foto(`sin-confirmar-${intentos}`);
      await telefono.tocar({ boton: 'Activar en este teléfono' });
      await esperar(1500);
    }
  });
  decir(`  ▪ se activó al intento ${activado ? intentos : 'ninguno de 3'}`);
  await foto('activado');
  comprobar('el panel dice «Activado»: la de prueba llegó por Google, se enseñó y mandó su acuse', activado, activado ? `al intento ${intentos}` : await telefono.mirar(() => document.querySelector('#avisos')?.innerText ?? 'sin sección'));

  const { datos } = await duena('GET', '/avisos');
  const mio = datos.telefonos?.[0];
  if (!mio) throw new Error('El teléfono no quedó en la lista: no hay a quién mandarle.');

  const rondas = {};
  const plazos = {};
  const ronda = async (nombre, antesDeCada, plazo = PLAZO_MS, despuesDeCada) => {
    [rondas[nombre], plazos[nombre]] = [[], plazo];
    for (let v = 0; v < VUELTAS; v += 1) {
      const estado = await antesDeCada?.();
      rondas[nombre].push({ ...(await mandar(rid, mio.id, plazo)), estado });
      await despuesDeCada?.();
      await esperar(500);
    }
  };
  if (PASOS.includes('uso')) {
    await ronda('en uso');
    await telefono.orden('cmd statusbar expand-notifications');
    await esperar(1200);
    await foto('cortina');
    await telefono.orden('cmd statusbar collapse');
  }
  await telefono.ponerPin('2580');
  if (PASOS.includes('bloqueado')) {
    await telefono.bloquear();
    await esperar(1500);
    comprobar('el teléfono está bloqueado con número', await telefono.bloqueado());
    await ronda('bloqueado');
    await telefono.orden('input keyevent 224');
    await esperar(1500);
    await foto('bloqueado-con-aviso');
    await telefono.desbloquear();
  }
  if (PASOS.includes('sin-restricciones')) comprobar('Chrome quedó «Sin restricciones» tocando los Ajustes', await paso('Ajustes → Aplicaciones → Chrome → batería → «Sin restricciones»', quitarLimite).catch(() => false));
  if (PASOS.includes('reposo')) await reposo(rid, mio.id);
  const cerrado = await paso('cerrar Chrome desde las apps recientes', () => telefono.cerrarDeRecientes(() => foto('recientes')));
  await foto('sin-chrome');
  comprobar('Chrome ya no está entre las apps recientes', Boolean(cerrado), `${cerrado ?? 'sigue ahí'}; procesos de Chrome: ${(await telefono.orden('pidof com.android.chrome || echo ninguno')).trim()}`);
  await telefono.bloquear();
  if (PASOS.includes('cerrado')) await ronda('Chrome cerrado y bloqueado');

  // Lo que pasa tras un rato quieto: Android lo duerme (Doze), primero ligero y a la media hora profundo. Aquí se le ordena,
  // en vez de esperar. Si el aviso no sale, se busca dónde se quedó: Chrome lo deja en una tarea que espera a que despierte.
  // «Sin límite» es Ajustes → Aplicaciones → Chrome → Batería → Sin restricciones: Android ya no detiene sus tareas.
  const alDespertar = {};
  const SUENOS = [
    ['ligero', 'light', 'sueño ligero'],
    ['dormido', 'deep', 'sueño profundo'],
    ['sin-limite', 'deep', 'sueño profundo, con Chrome sin límite de batería', VIDA_MS],
  ];
  for (const [paso_, modo, nombre, plazo] of SUENOS) {
    if (!PASOS.includes(paso_)) continue;
    if (paso_ === 'sin-limite') {
      await telefono.desbloquear();
      const enAjustes = await paso('Ajustes → Aplicaciones → Chrome → batería → «Sin restricciones»', quitarLimite).catch(() => false);
      comprobar('el ajuste se puede cambiar tocando el teléfono', enAjustes);
      if (!enAjustes) await telefono.orden('dumpsys deviceidle whitelist +com.android.chrome');
      await telefono.orden('input keyevent 3');
      await telefono.bloquear();
    }
    await telefono.orden('logcat -c');
    await telefono.orden('dumpsys battery unplug');
    // Se junta tras cada aviso: en una ronda larga el registro del teléfono da la vuelta y se pierde lo primero.
    const anotado = new Set();
    const juntar = async () => {
      for (const l of (await telefono.orden('logcat -d -v time')).split('\n')) if (/gcm|fcm|c2dm|deviceidle|heartbeat|cr_|chromium/i.test(l)) anotado.add(l);
    };
    await ronda(
      nombre,
      async () => {
        await telefono.orden(`dumpsys deviceidle force-idle ${modo}`);
        return (await telefono.orden(`dumpsys deviceidle get ${modo}`)).trim();
      },
      plazo,
      juntar,
    );
    decir(`  ${nombre}: Android dice ${[...new Set(rondas[nombre].map((r) => r.estado))].join(', ')}`);
    decir(`  ${nombre}: salió → tardó: ${rondas[nombre].map((r) => `${r.enviado.slice(11, 23)} → ${r.ms === null ? 'no llegó' : `${(r.ms / 1000).toFixed(1)} s`}`).join(' · ')}`);
    writeFileSync(join(SALIDA, `${paso_}.log`), [...anotado].slice(-6000).join('\n'));
    if (rondas[nombre].some((r) => r.ms === null)) {
      const tareas = await telefono.orden('dumpsys jobscheduler com.android.chrome');
      writeFileSync(join(SALIDA, `${paso_}-tareas.txt`), tareas);
      decir(tareas.split('\n').filter((l) => /JOB #.*BackgroundTaskJobService|Unsatisfied|Required constraints/.test(l)).slice(0, 12).map((l) => `    ${l.trim()}`).join('\n'));
    }
    const antes = await telefono.marcaDelAviso(/^Prueba/);
    await telefono.orden('dumpsys deviceidle unforce; dumpsys battery reset');
    const en = Date.now();
    await telefono.orden('input keyevent 224');
    while (Date.now() - en < 30_000 && (await telefono.marcaDelAviso(/^Prueba/)) === antes) await esperar(300);
    alDespertar[nombre] = (await telefono.marcaDelAviso(/^Prueba/)) === antes ? null : Date.now() - en;
    decir(`  al despertarlo: ${alDespertar[nombre] === null ? 'nada nuevo en 30 s' : `llega el último en ${(alDespertar[nombre] / 1000).toFixed(1)} s`}`);
    await telefono.bloquear();
  }
  await telefono.orden('dumpsys deviceidle whitelist -com.android.chrome');
  for (const [nombre, lista] of Object.entries(rondas)) {
    if (!['sueño ligero', 'sueño profundo'].includes(nombre)) {
      comprobar(`${nombre}: llega en menos de ${plazos[nombre] === VIDA_MS ? '4 minutos' : 'un minuto'}`, lista.every((r) => r.ms !== null), enSegundos(lista));
      continue;
    }
    // Se comprueba lo que de verdad pasa. Si un día Chrome lo cambia, esto sale en rojo y hay que contarlo.
    const [llegan, al] = [lista.filter((r) => r.ms !== null).length, alDespertar[nombre]];
    comprobar(`${nombre}: no llega, y sale en cuanto el teléfono despierta (es un límite de Chrome)`, llegan === 0 && al !== null, `dormido, ${llegan} de ${lista.length}; al despertar, ${al === null ? 'tampoco' : `${(al / 1000).toFixed(1)} s`}`);
  }

  await telefono.desbloquear();
  if (PASOS.includes('salir')) {
    await paso('«Salir» en el panel lo quita de la lista', async () => {
      await telefono.abrir(`${frente.panel}/admin/ajustes`);
      await telefono.tocar({ boton: 'Salir' }, { plazo: 40_000 });
      await telefono.buscar({ campo: 'Tu correo' });
    });
    await foto('salio');
    const despues = (await duena('GET', '/avisos')).datos.telefonos;
    comprobar('tras «Salir» ese teléfono ya no está en la lista', despues.length === 0, `${despues.length} en la lista`);
  }
  writeFileSync(join(SALIDA, 'avisos.json'), JSON.stringify({ rondas }, null, 1));
} catch (error) {
  comprobar('el guion llegó al final', false, error.message);
  decir(error.stack);
  await foto('fallo-final').catch(() => undefined);
} finally {
  const googleCambio = cambioGoogle ? await cambioGoogle() : null;
  if (telefono) await guardarRegistro(telefono, SALIDA);
  writeFileSync(join(SALIDA, 'avisos-resultados.json'), JSON.stringify({ roto: ROTO, resultados, pasos, googleCambio }, null, 1));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}

const mal = resultados.filter((r) => !r.bien);
decir(`\n${resultados.length - mal.length} de ${resultados.length} comprobaciones bien.`);
process.exit(mal.length ? 1 : 0);
