#!/usr/bin/env node
/**
 * El teléfono del mesero (T-4.100; P1 partes B, D y F): Safari en el iPhone simulado (`UDID=…`) o Chrome en el Android.
 * Autorizar el aparato, entrar con PIN, oír y ver cada comanda, bloquearlo y ponerse al día, quedarse sin internet y
 * perder la autorización con la sesión abierta. El comensal y la dueña van por la API: aquí se mide el teléfono.
 *
 * `ROTO=1` es el control: el mismo guion con un build sin línea de avisos y con la alerta muda. Tiene que salir en rojo.
 * `PASOS=comandas,bloqueo,…` corre sólo ésos; `VUELTAS`, cuántas veces cada uno. Además, `deslice`, `inercia`, `atender`, `agotado` y
 * `tarjeta` (T-4.139, en `mesero-avisa.mjs`): cada uno trae su propia Carta rota.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { escucharAudio } from './audio-chrome.mjs';
import { comun, decir, esperar, esperarA, levantar, notasDeLaCampana, SALIDA, secreto } from './entorno.mjs';
import { pasoAgotado, pasoAtender, pasoDeslice, pasoInercia, pasoTarjeta, ROTURAS } from './mesero-avisa.mjs';
import { Oido } from './oido.mjs';
import { signo } from './resultados.mjs';
import { distRoto } from './roto.mjs';
import { abrirTelefono, EN_IPHONE, pasosDe, tocarHasta } from './telefono.mjs';
import { Vigia } from './vigia.mjs';

const ROTO = process.env.ROTO === '1';
const VUELTAS = Number(process.env.VUELTAS ?? '5');
const PASOS = (process.env.PASOS || 'comandas,bloqueo,sin-internet,baja').split(',');
const PERSONA = 'Marisol';
// Un paso mal escrito no corre nada: tiene que decirlo, no salir en verde.
const CONOCIDOS = ['comandas', 'bloqueo', 'sin-internet', 'baja', 'quieta', 'deslice', 'inercia', 'atender', 'agotado', 'tarjeta', 'ajustes'];
const desconocidos = PASOS.filter((p) => !CONOCIDOS.includes(p));
if (desconocidos.length) throw new Error(`Pasos que este guion no tiene: ${desconocidos.join(', ')}. Los que hay: ${CONOCIDOS.join(', ')}.`);

const propias = PASOS.flatMap((p) => ROTURAS[p] ?? []);
const { frente, servidor, duena, apagar } = await levantar({
  duena: true,
  // La tarjeta de los avisos sólo sale si el servidor tiene con qué firmarlos: otra API, con una llave desechable.
  avisos: PASOS.includes('tarjeta'),
  dist: ROTO ? distRoto(propias.length ? propias : ['/api/v1/op/eventos', ['createOscillator', 'sinOscilador']]) : undefined,
});
const NOTAS = await notasDeLaCampana();
/** Lo medido por `deslice`, `atender`, `agotado` y `tarjeta`. */
const medidas = {};
let telefono;
let vigia;
let oido = null;
let audio = null;
const decirAudio = async (desde, cuando = '') => audio && decir(`    audio de Chrome${cuando}: ${await audio.resumen(desde)}`);
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);
const resultados = [];
const sinProbar = [];
/** En Android, por comanda y en ms desde que se confirmó: cuándo pidió la página el tono y cuándo lo oyó el grabador. */
const campanasDe = [];
/** En Android: qué pasó con el sonido y la vibración en cada ajuste del teléfono (`PASOS=ajustes`). */
const ajustes = [];
const anotar = (c) => {
  resultados.push(c);
  decir(`  ${signo(c)} ${c.nombre}${c.detalle ? `: ${c.detalle}` : ''}`);
};
const comprobar = (nombre, bien, detalle = '') => anotar({ nombre, bien, detalle });
const lista = (tiempos) => tiempos.map((t) => (t === null ? 'no' : `${(t / 1000).toFixed(2)} s`)).join(' · ');
const enMenosDe = (tiempos, ms) => tiempos.length > 0 && tiempos.every((t) => t !== null && t <= ms);

const codigoEnPantalla = () => telefono.mirar(() => /[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}/.exec(document.querySelector('[aria-label^="Código QR de "]')?.getAttribute('aria-label') ?? '')?.[0] ?? null);
async function autorizar() {
  if (!(await esperarA(async () => Boolean(await codigoEnPantalla().catch(() => null)), { plazo: 40_000, paso: 300 }))) throw new Error('El teléfono no enseña ningún código.');
  await vigia.mirar();
  const codigo = secreto(await codigoEnPantalla(), 'codigo-de-aparato');
  const aparato = await servidor.aprobarAparato(codigo, 'Teléfono de prueba');
  const en = Date.now();
  return { aparato, tardo: await vigia.tardo('¿Quién eres\\?', en, { plazo: 20_000 }) };
}
async function entrarConPin() {
  await tocarHasta(telefono, { boton: `Entrar como ${PERSONA}` }, () => telefono.hay({ boton: comun.PIN_DESARROLLO[0] }));
  for (const d of comun.PIN_DESARROLLO) await telefono.tocar({ boton: d });
  await telefono.tocar({ boton: 'Entrar' });
  await telefono.buscar({ empieza: 'Mesa 1, ' });
}

/** Lo que se mide y no se juzga, con su motivo en el detalle: no cuenta ni bien ni mal. */
const sinJuzgar = (nombre, detalle) => {
  sinProbar.push({ nombre, detalle, sinJuzgar: true });
  decir(`  ≈ ${nombre}, medido sin juzgar: ${detalle}`);
};

/** Lo del sonido, si hubo cómo oírlo. En el iPhone simulado puede no haber: se dice «no probado», que no es ni bien ni mal. */
let sinSonido = 'no hubo con qué oírlo';
const comprobarSonido = (nombre, bien, detalle) => {
  if (oido) return comprobar(nombre, bien, detalle);
  if (!EN_IPHONE) return comprobar(nombre, false, sinSonido);
  sinProbar.push({ nombre, detalle: sinSonido });
  return decir(`  – ${nombre}: no probado, ${sinSonido}`);
};
/**
 * El control del sonido en el iPhone: las mismas notas, en una página que no es de Carta y que sólo tiene un botón. Si
 * ni ésa se oye, el callado es el iPhone simulado y no Carta.
 */
const suenaElTelefono = async () => {
  const ruta = '/prueba-de-sonido';
  frente.paginas.set(
    ruta,
    `<!doctype html><meta name="viewport" content="width=device-width"><button style="font-size:2rem;margin:4rem 2rem">Que suene</button><script>
    document.querySelector('button').onclick = async () => {
      const c = (window.ctx = new AudioContext());
      await c.resume();
      const t = c.currentTime + 0.05;
      ${JSON.stringify(NOTAS)}.forEach(({ hz, desde, hasta }) => {
        const o = c.createOscillator(), g = c.createGain();
        o.frequency.value = hz; g.gain.value = 0.25; o.connect(g).connect(c.destination); o.start(t + desde); o.stop(t + hasta);
      });
    };</script>`,
  );
  await telefono.abrir(`${frente.carta}${ruta}`);
  let oyo = 0;
  let motor = null;
  for (let vez = 0; vez < 3 && !oyo; vez += 1) {
    const en = Date.now();
    await telefono.tocar({ boton: 'Que suene' });
    await esperar(3000);
    oyo = oido.entre(en).length;
    motor = await telefono.mirar(() => window.ctx && { estado: window.ctx.state, reloj: Math.round(window.ctx.currentTime * 1000) });
  }
  decir(`    una página cualquiera con las mismas notas: ${oyo ? 'se oye' : 'no se oye'} (el sonido de Safari dice «${motor?.estado}», reloj en ${motor?.reloj} ms; en la Mac, ${oido.sonidos.length} sonidos)`);
  return oyo > 0;
};

try {
  oido = await new Oido({ notas: NOTAS }).empezar().catch((error) => (decir(`  (sin oído: ${error.message})`), null));
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));
  if (EN_IPHONE && oido && !(await suenaElTelefono())) {
    await oido.parar(join(SALIDA, 'bocina.wav'));
    [oido, sinSonido] = [null, 'este iPhone simulado no saca ningún sonido, tampoco el de una página cualquiera'];
  }
  vigia = new Vigia(telefono);
  await paso('abrir el enlace «Entrada del personal»', async () => {
    await telefono.abrir(`${frente.carta}/staff/${comun.SLUG}`);
    await esperarA(async () => Boolean(await codigoEnPantalla().catch(() => null)), { plazo: 40_000 });
  });
  // Aquí y no antes: abrir la dirección cambia de pestaña.
  if (!EN_IPHONE) audio = await escucharAudio(telefono).catch((error) => (decir(`  (sin el registro del audio de Chrome: ${error.message})`), null));
  await foto('codigo');
  comprobar('sin autorizar se ve un código y ningún nombre', !(await telefono.hay({ boton: `Entrar como ${PERSONA}` })));
  let { aparato, tardo } = await paso('la dueña lo aprueba y pasa solo a los nombres', autorizar);
  const aprobaciones = [tardo];
  await foto('nombres');
  await paso('entrar con el PIN', entrarConPin);
  await foto('mesas');

  const otro = await comun.PersonalDeGuion.entrar(servidor, { persona: 'Lupita', aparato: 'El del guion' });
  const mesas = servidor.mesas();
  const platillo = servidor.sql(`select p.id from platillo p join restaurante r on r.id = p.restaurante_id where r.slug = '${comun.SLUG}' and p.nombre = 'Guacamole de la casa'`);
  await vigia.mirar();
  decir(`  reloj del teléfono: ${Math.round(vigia.desfase)} ms de diferencia, ± ${vigia.duda} ms`);
  const comensal = await comun.ComensalHttp.sentar(servidor, otro, mesas[0]);
  /** Una ronda más en la mesa 1. Devuelve el momento en que el servidor la dio por enviada. */
  const pedir = async () => {
    await comensal.agregar(platillo);
    await comensal.confirmar();
    return Date.now();
  };
  const COMANDA = 'Mesa 1, Comanda lista';
  /** Otro mesero la atiende y la sirve, para que la siguiente vuelva a empezar de cero. */
  const servir = async () => {
    for (const { id } of (await otro.http.pedir('GET', '/comandas')).datos.comandas) {
      await otro.http.pedir('POST', `/comandas/${id}/atender`);
      await otro.http.pedir('POST', `/comandas/${id}/servir`);
    }
    await vigia.tardo('Mesa 1, Atendida', Date.now(), { plazo: 20_000 });
    await esperar(1200);
  };

  /** La vibración se cuenta donde la página la pide, con lo que contesta Chrome. `false`: este navegador no la tiene. */
  const contarVibraciones = () =>
    telefono.mirar(() => {
      window.vibraciones = [];
      if (!navigator.vibrate) return false;
      const deVerdad = (window.vibrarDeVerdad ??= navigator.vibrate.bind(navigator));
      navigator.vibrate = (patron) => {
        const acepto = deVerdad(patron);
        window.vibraciones.push({ patron: patron.join(','), acepto });
        return acepto;
      };
      return true;
    });

  if (PASOS.includes('comandas')) {
    decir('▶ Cada comanda se ve y suena');
    if (oido) {
      const en = Date.now();
      await esperar(4000);
      comprobar('sin comandas, silencio (el oído no inventa)', oido.entre(en).length === 0);
    }
    const vio = [];
    const oyo = [];
    const vibra = await contarVibraciones();
    for (let v = 1; v <= VUELTAS; v += 1) {
      const en = await pedir();
      vio.push(await vigia.tardo(COMANDA, en - 500));
      await esperar(1500);
      const campanas = oido?.entre(en - 500) ?? [];
      // Que suene una sola vez lo dice el grabador; en cuánto, la hora en que la página pidió el tono, porque lo grabado llega
      // además con el retraso del emulador (unos 450 ms de mediana). Sin ese registro se mide hasta lo grabado, que es más duro.
      const pedida = audio?.pedidas(en - 500)[0];
      if (oido) oyo.push(campanas.length === 1 ? Math.max(0, (pedida ?? campanas[0].t) - en) : null);
      if (audio && oido) campanasDe.push({ pedida: pedida ? pedida - en : null, grabada: campanas[0] ? campanas[0].t - en : null, veces: campanas.length });
      if (pedida && campanas.length === 1) decir(`    el tono se pidió a los ${pedida - en} ms y se grabó ${campanas[0].t - pedida} ms después`);
      await decirAudio(en - 500);
      if (v === 1) await foto('comanda');
      await servir();
    }
    comprobar('la comanda se ve en 1 segundo o menos', enMenosDe(vio.map((t) => (t === null ? null : Math.max(0, t - 500))), 1000), lista(vio.map((t) => (t === null ? null : Math.max(0, t - 500)))));
    comprobarSonido('y suena una sola vez, en 1 segundo o menos', enMenosDe(oyo, 1000), lista(oyo));
    if (vibra) {
      const pedidas = await telefono.mirar(() => window.vibraciones);
      comprobar('y vibra una vez cada una', pedidas.length === VUELTAS && pedidas.every((x) => x.acepto && x.patron === '70,60,70,60,250'), `${pedidas.filter((x) => x.acepto).length} de ${VUELTAS}`);
    } else decir('    este navegador no sabe vibrar');
    await paso('atender y servir desde el teléfono', async () => {
      await pedir();
      await telefono.tocar({ empieza: COMANDA });
      await telefono.tocar({ boton: 'Atender' });
      await esperar(800); // nadie toca dos botones en un tercio de segundo: el segundo toque se ignora a propósito
      await telefono.tocar({ boton: 'Servida' });
      await esperar(800);
      await telefono.tocar({ boton: '← Mesas' });
      await telefono.buscar({ empieza: 'Mesa 1, Atendida' });
    });
  }

  if (PASOS.includes('ajustes')) {
    decir('▶ Vibrar, según los ajustes del teléfono');
    /** Lo que Android anotó de Chrome: cada golpe, con cuánto duró o por qué no lo dio. */
    const golpes = async () => (await telefono.orden('dumpsys vibrator_manager')).split('\n').map((x) => x.trim()).filter((x) => /com\.android\.chrome/.test(x) && /^\d\d-\d\d /.test(x));
    const TACTIL = ['haptic_feedback_enabled', 'haptic_feedback_intensity'];
    const comoEsta = async () => ({
      timbre: /mode \(internal\) = (\w+)/.exec(await telefono.orden('dumpsys audio'))?.[1] ?? '?',
      tactil: (await telefono.orden(TACTIL.map((a) => `settings get system ${a}`).join('; '))).trim().split(/\s+/).join('/'),
      noMolestar: (await telefono.orden('settings get global zen_mode')).trim(),
    });
    const deFabrica = await comoEsta();
    decir(`    de fábrica: ${JSON.stringify(deFabrica)}`);
    const NORMAL = [...deFabrica.tactil.split('/').map((v, i) => (v === 'null' ? `settings delete system ${TACTIL[i]}` : `settings put system ${TACTIL[i]} ${v}`)), 'cmd notification set_dnd off', 'cmd audio set-ringer-mode NORMAL'];
    /** Nombre, lo que se le pide y cómo se sabe que quedó. `zen_mode`: 1 es «No molestar» de siempre; 2, silencio total. */
    const AJUSTES = [
      ['como viene', [], () => true],
      ['respuesta táctil apagada', ['settings put system haptic_feedback_enabled 0', 'settings put system haptic_feedback_intensity 0'], (e) => e.tactil === '0/0'],
      ['modo vibrar', ['cmd audio set-ringer-mode VIBRATE'], (e) => e.timbre === 'VIBRATE'],
      ['modo silencio', ['cmd audio set-ringer-mode SILENT'], (e) => e.timbre === 'SILENT'],
      ['«No molestar»', ['cmd notification set_dnd priority'], (e) => e.noMolestar === '1'],
      ['«No molestar», silencio total', ['cmd notification set_dnd none'], (e) => e.noMolestar === '2'],
      ['otra vez como viene', [], () => true],
    ];
    for (const [nombre, ordenes, quedo] of AJUSTES) {
      const dicho = [];
      if (ajustes.length || sinProbar.length) for (const o of NORMAL) await telefono.orden(`${o} 2>&1; true`);
      for (const o of ordenes) {
        const r = (await telefono.orden(`${o} 2>&1; true`)).trim();
        if (r) dicho.push(`${o}: ${r.split('\n')[0].slice(0, 160)}`);
      }
      await esperar(1500);
      const estado = await comoEsta();
      if (!quedo(estado)) {
        sinProbar.push({ nombre, detalle: `no se dejó poner desde adb: ${dicho.join(' · ') || JSON.stringify(estado)}` });
        decir(`  – ${nombre}: no se dejó poner desde adb (${dicho.join(' · ') || 'sin decir por qué'}; quedó ${JSON.stringify(estado)})`);
        continue;
      }
      await contarVibraciones();
      const antes = new Set(await golpes());
      let sono = 0;
      for (let v = 0; v < VUELTAS; v += 1) {
        const en = await pedir();
        await vigia.tardo(COMANDA, en - 500);
        await esperar(1500);
        sono += Number(oido?.entre(en - 500).length === 1);
        await servir();
      }
      const pedidas = await telefono.mirar(() => window.vibraciones);
      const nuevos = [...new Set(await golpes())].filter((g) => !antes.has(g));
      const que = {};
      for (const g of nuevos) {
        const suerte = /\|\s*(\w+)\s*\|\s*duration/.exec(g)?.[1] ?? 'sin entender';
        que[suerte] = (que[suerte] ?? 0) + 1;
      }
      const caso = { nombre, estado, dicho, comandas: VUELTAS, sono: oido ? sono : null, pedidas: pedidas.length, aceptadas: pedidas.filter((x) => x.acepto).length, golpes: que, registro: nuevos };
      ajustes.push(caso);
      decir(`    ${nombre} ${JSON.stringify(estado)}: ${VUELTAS} comandas; sonó en ${caso.sono ?? '?'}; Chrome aceptó ${caso.aceptadas} de ${caso.pedidas}; Android, por golpe: ${JSON.stringify(que)}`);
      for (const g of nuevos.slice(0, 3)) decir(`      ${g.slice(0, 300)}`);
      if (/como viene/.test(nombre)) comprobar(`${nombre}, Android da los tres golpes de cada comanda`, que.finished === 3 * VUELTAS, JSON.stringify(que));
    }
    for (const o of NORMAL) await telefono.orden(`${o} 2>&1; true`);
  }

  if (PASOS.includes('bloqueo')) {
    decir('▶ Bloqueado mientras piden');
    await telefono.ponerPin?.('2580');
    const alDia = [];
    const segundos = [...Array(VUELTAS - 1).fill(20), Number(process.env.BLOQUEO_LARGO_S ?? '300')];
    for (const [i, s] of segundos.entries()) {
      await decirAudio(Date.now(), ', antes de bloquear');
      await telefono.bloquear();
      await esperar((s * 1000) / 2);
      if (telefono.bloqueado && !(await telefono.bloqueado())) decir('    (ojo: el teléfono no está bloqueado)');
      await pedir();
      await esperar((s * 1000) / 2);
      const en = Date.now();
      await telefono.desbloquear();
      const despierto = Date.now();
      alDia.push(await vigia.tardo(COMANDA, despierto)); // desde que se ve la página, ya con el número escrito
      await decirAudio(en, ', al desbloquear');
      decir(`    ${s} s bloqueado; desbloquear tardó ${despierto - en} ms${vigia.recargas ? `; la página se ha vuelto a cargar ${vigia.recargas} veces` : ''}`);
      if (i === segundos.length - 1) await foto('desbloqueado');
      await servir();
    }
    comprobar(`tras el bloqueo (${segundos.join(', ')} s) está al día en 3 segundos o menos`, enMenosDe(alDia, 3000), lista(alDia));
  }

  if (PASOS.includes('sin-internet')) {
    decir('▶ El wifi se queda sin internet');
    const letrero = [];
    const vuelta = [];
    const suena = [];
    for (let v = 1; v <= Math.min(VUELTAS, 3); v += 1) {
      frente.estado.callado = true;
      const corte = Date.now();
      await pedir();
      letrero.push(await vigia.tardo('Sin conexión\\. Reintentando', corte, { plazo: 80_000 }));
      if (v === 1) await foto('sin-internet');
      frente.estado.callado = false;
      const en = Date.now();
      vuelta.push(await vigia.tardo(COMANDA, en, { plazo: 80_000 }));
      await esperar(1500);
      const campanas = oido?.entre(en) ?? [];
      suena.push(campanas.length === 1 ? campanas[0].t - en : null);
      await decirAudio(en);
      await servir();
    }
    comprobar('dice «Sin conexión. Reintentando…» en un minuto o menos', enMenosDe(letrero, 60_000), lista(letrero));
    comprobar('al volver, la comanda aparece sola en unos 10 segundos', enMenosDe(vuelta, 15_000), lista(vuelta));
    comprobarSonido('y suena al volver', enMenosDe(suena, 15_000), lista(suena));
  }

  if (PASOS.includes('quieta')) {
    decir('▶ Una mesa sin movimiento (1, 2, 3 y 4 minutos; suena a los 3)');
    const rid = servidor.sql(`select id from restaurante where slug = '${comun.SLUG}'`);
    const r = await duena('PATCH', `/restaurantes/${rid}`, {
      mesas_sin_movimiento: { amarillo_min: 1, rojo_min: 2, revisar_min: 3, cerrar_primero_min: 4, sonidos: { amarillo: false, rojo: false, revisar: true, cerrar_primero: false } },
    });
    if (r.estado !== 200) throw new Error(`No se guardaron los tiempos: HTTP ${r.estado}`);
    // La app los lee con las mesas: basta con que algo cambie. Servir es la última acción, y desde ahí se cuenta.
    await pedir();
    await servir();
    const quieta = Date.now();
    await vigia.mirar();
    const fila = 'Mesa 1: \\d+ min sin moverse';
    const salio = await vigia.tardo(fila, quieta, { plazo: 225_000 });
    await foto('sin-movimiento');
    await esperar(40_000); // para ver que no vuelve a sonar
    const campanas = oido?.entre(quieta) ?? [];
    const enMinutos = (ms) => `${Math.floor(ms / 60_000)}:${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}`;
    comprobar('la mesa quieta sale arriba entre los 3 minutos y los 3 y medio', salio !== null && salio >= 175_000 && salio <= 210_000, salio === null ? 'no salió' : enMinutos(salio));
    comprobarSonido('la mesa quieta suena una sola vez', campanas.length === 1 && campanas[0].t - quieta >= 175_000 && campanas[0].t - quieta <= 210_000, campanas.map((c) => enMinutos(c.t - quieta)).join(' · ') || 'no sonó');
    await telefono.tocar({ boton: 'Todo bien en la mesa 1' });
    const bien = Date.now();
    comprobar('«Todo bien» quita la fila', await esperarA(async () => !(await telefono.hay({ empieza: 'Mesa 1: ' })), { plazo: 8000 }));
    await esperar(120_000);
    await telefono.bloquear();
    await esperar(Math.max(0, bien + 190_000 - Date.now()));
    const en = Date.now();
    await telefono.desbloquear();
    const alVolver = await vigia.tardo(fila, en, { plazo: 15_000 });
    await esperar(8000);
    comprobar('si llegó a los 3 minutos con el teléfono bloqueado, al desbloquear la fila se ve', alVolver !== null, alVolver === null ? 'no se ve' : `${(alVolver / 1000).toFixed(1)} s`);
    comprobarSonido('y no suena', oido?.entre(en - 60_000).length === 0);
    await foto('sin-movimiento-tras-bloqueo');
  }

  const avisa = { telefono, frente, servidor, duena, otro, mesas, comensal, comprobar, anotar, sinJuzgar, foto, VUELTAS, medidas };
  if (PASOS.includes('agotado')) await pasoAgotado(avisa);
  if (PASOS.includes('deslice')) await pasoDeslice(avisa);
  if (PASOS.includes('inercia')) await pasoInercia(avisa);
  if (PASOS.includes('atender')) await pasoAtender(avisa);
  if (PASOS.includes('tarjeta')) await pasoTarjeta(avisa);

  if (PASOS.includes('baja')) {
    decir('▶ Perder la autorización con la sesión abierta');
    const saca = [];
    for (let v = 1; v <= VUELTAS; v += 1) {
      await vigia.mirar();
      await aparato.baja();
      const en = Date.now();
      saca.push(await vigia.tardo('Código QR de ', en, { plazo: 30_000 }));
      if (v === 1) await foto('dado-de-baja');
      ({ aparato, tardo } = await autorizar());
      aprobaciones.push(tardo);
      await entrarConPin();
    }
    comprobar('dado de baja, vuelve solo a la pantalla del código', enMenosDe(saca, 10_000), lista(saca));
  }
  comprobar('aprobado, pasa solo a los nombres en 10 segundos o menos', enMenosDe(aprobaciones, 10_000), lista(aprobaciones));
} catch (error) {
  comprobar('el guion llegó al final', false, error.message);
  decir(error.stack);
} finally {
  writeFileSync(join(SALIDA, 'mesero.json'), comun.limpio(JSON.stringify({ telefono: EN_IPHONE ? 'iPhone' : 'Android', roto: ROTO, resultados, sinProbar, pasos, medidas, ...(campanasDe.length && { campanas: campanasDe }), ...(ajustes.length && { ajustes }) }, null, 1)));
  await oido?.parar(join(SALIDA, 'bocina.wav')).catch?.(() => undefined);
  if (audio) writeFileSync(join(SALIDA, 'audio-chrome.json'), JSON.stringify({ sucesos: audio.sucesos, sonidos: oido?.sonidos ?? [] }, null, 1));
  audio?.cerrar();
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}
const mal = resultados.filter((r) => !r.bien);
decir(`\n${resultados.length - mal.length} de ${resultados.length} comprobaciones bien.`);
process.exit(mal.length ? 1 : 0);
