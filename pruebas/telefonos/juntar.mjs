#!/usr/bin/env node
/**
 * Junta lo que midieron las corridas de «Teléfonos simulados» (T-4.100) para el informe: ninguna cifra va a mano.
 *
 * Uso: `node pruebas/telefonos/juntar.mjs <carpeta de artefactos> <informe.md> <id de corrida>…`. En la carpeta van los
 * artefactos de cada corrida, descomprimidos en `<sha de 8>/<id del trabajo>/`. Los minutos y el enlace de cada trabajo los
 * da GitHub (`gh api`). Escribe los datos en un `.json` junto al informe y rehace en él los bloques entre
 * `<!-- tabla:… -->` y `<!-- /tabla:… -->`. Las corridas se suman a las que ya están en ese `.json`: los artefactos se borran a los
 * 14 días y un trabajo puede salir de la matriz, y lo que midieron no se pierde. Sin corridas, `juntar.mjs - <informe.md>` sólo
 * rehace los bloques.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { TRABAJOS, enLaCorta } from './matriz.mjs';
import { mediana, resumenDeInercia, resumenDeLetra } from './medidas.mjs';
import { cayoLoRoto, comprobaciones, resultadosDe } from './resultados.mjs';

const [carpeta, informe, ...corridas] = process.argv.slice(2);
if (!informe) throw new Error('Uso: juntar.mjs <carpeta de artefactos> <informe.md> <id de corrida>…');
const DATOS = informe.replace(/\.md$/, '.json');
const REPO = 'repos/klvinlopez/carta';
const gh = (ruta) => JSON.parse(execFileSync('gh', ['api', ruta], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
const NOMBRE = { ios: 'iPhone', android: 'Android' };

/**
 * Del mesero en Android, por comanda y en ms desde que se confirmó: cuándo pidió la página el tono y cuándo lo oyó el
 * grabador del emulador, que entrega el sonido tarde. Las corridas de antes de que el guion lo guardara traen la hora del
 * grabador en el detalle de «y suena…», y la del tono en su registro de audio.
 */
function campanasDe(dir, datos) {
  if (datos?.campanas || !existsSync(join(dir, 'audio-chrome.json'))) return datos?.campanas;
  const oidas = datos?.resultados.find((r) => r.nombre.startsWith('y suena una sola vez'))?.detalle.split(' · ');
  if (!oidas) return undefined;
  const { sucesos, sonidos } = JSON.parse(readFileSync(join(dir, 'audio-chrome.json'), 'utf8'));
  const tonos = sucesos.filter((s) => s.nodo === 'Oscillator').map((s) => s.t);
  const pedidas = tonos.filter((t, i) => i === 0 || t - tonos[i - 1] >= 600);
  return oidas.map((oida, i) => {
    const sonido = sonidos.find((s) => s.t - pedidas[i] > -100 && s.t - pedidas[i] < 1500);
    const grabada = oida === 'no' ? null : Math.round(parseFloat(oida) * 1000);
    const retraso = sonido && pedidas[i] !== undefined ? sonido.t - pedidas[i] : null;
    return { pedida: grabada !== null && retraso !== null ? grabada - retraso : null, grabada, veces: grabada === null ? 0 : 1, sinHora: grabada === null && pedidas[i] !== undefined };
  });
}

/** En qué rondas, ya enviada, «Pedir otra vez» quedó fuera de la vista: según si se confirmó con el teclado abierto. */
function deslizadaDe(datos) {
  const con = datos?.resultados?.filter((r) => r.hoja);
  if (!con?.length) return undefined;
  const de = (abierto) => {
    const suyas = con.filter((r) => Boolean(r.tecladoAlTocar) === abierto);
    return { rondas: suyas.length, fuera: suyas.filter((r) => !r.hoja.pedirOtraVezALaVista).map((r) => r.ronda) };
  };
  return { abierto: de(true), cerrado: de(false) };
}

/** Del experimento del toque cancelado: por página, cuántos toques cayeron en el botón y cuántos canceló el navegador. */
function canceladosDe(datos) {
  if (!datos?.vueltas?.[0]?.cual) return undefined;
  return Object.fromEntries(
    [...'ABCD'].map((cual) => {
      const suyos = datos.vueltas.filter((v) => v.cual === cual && ['bien', 'cancelado', 'sin click'].includes(v.como));
      return [cual, { toques: suyos.length, cancelados: suyos.filter((v) => v.como === 'cancelado').length }];
    }),
  );
}

/** Trabajos temporales que ya no están en la matriz y de los que el informe cita una medida. */
const RETIRADOS = {
  'ios-animacion': { que: 'temporal: animaciones de 1 ms en Safari' },
  'ios-animacion-18': { que: 'temporal: animaciones de 1 ms en Safari, iOS 18' },
};
const CONOCIDOS = { ...RETIRADOS, ...TRABAJOS };
const nombreDe = (id) => `${NOMBRE[id.split('-')[0]]} · ${CONOCIDOS[id].que}`;
// GitHub sólo da el nombre del trabajo: con dos iguales, uno se quedaría con lo del otro.
const repetidos = Object.keys(TRABAJOS).filter((id, i, todos) => todos.findIndex((otro) => nombreDe(otro) === nombreDe(id)) !== i);
if (repetidos.length) throw new Error(`En la matriz hay dos trabajos con el mismo «que»: ${repetidos.join(', ')}.`);

/** Todos los intentos: si alguien repitió un trabajo, el primero no desaparece. */
const trabajosDe = (corrida) => gh(`${REPO}/actions/runs/${corrida}/jobs?filter=all&per_page=100`).jobs;

/** De `animacion.json`: la medida de las animaciones de 1 ms. */
function resumenDeAnimacion({ rejilla, ayuda }) {
  const aEscondido = rejilla['b 1 ms'];
  return { cajas: aEscondido.cajas, quedaronALaVista: aEscondido.pintadoMal, avance: aEscondido.avance ?? aEscondido.porCarga.flatMap((c) => c.avanceDeLasMalas ?? [])[0] ?? null, ayuda: ayuda.map(({ como, veces, pintado }) => ({ como, veces, pintado })) };
}

const trabajos = existsSync(DATOS) ? JSON.parse(readFileSync(DATOS, 'utf8')) : [];
for (const corrida of corridas) {
  const { head_sha: sha } = gh(`${REPO}/actions/runs/${corrida}`);
  const jobs = trabajosDe(corrida);
  const intento = Math.max(...jobs.map((j) => j.run_attempt));
  for (const job of jobs) {
    if (job.status !== 'completed' || job.conclusion === 'skipped' || !/^(iPhone|Android) · /.test(job.name)) continue;
    const id = Object.keys(CONOCIDOS).find((t) => job.name === nombreDe(t));
    if (!id) {
      if (!trabajos.some((t) => t.enlace === job.html_url)) console.warn(`Se descarta «${job.name}» de la corrida ${corrida}: ya no está en la matriz y no había nada guardado.`);
      continue;
    }
    // Los artefactos son los del último intento.
    const dir = join(carpeta, sha.slice(0, 8), id);
    const datos = job.run_attempt === intento ? resultadosDe(dir) : null;
    const crudo = (archivo) => (job.run_attempt === intento && existsSync(join(dir, archivo)) ? JSON.parse(readFileSync(join(dir, archivo), 'utf8')) : null);
    const [animacion, letra, mesero] = [crudo('animacion.json'), crudo('letra.json'), crudo('mesero.json')];
    const antes = trabajos.findIndex((t) => t.enlace === job.html_url);
    if (antes >= 0 && !datos && !animacion && !letra) continue;
    if (antes >= 0) trabajos.splice(antes, 1);
    trabajos.push({
      id,
      que: job.name,
      cae: CONOCIDOS[id].cae,
      aparte: Boolean(CONOCIDOS[id].aparte),
      corta: Boolean(TRABAJOS[id]) && enLaCorta(id),
      animacion: animacion ? resumenDeAnimacion(animacion) : undefined,
      letra: letra ? resumenDeLetra(letra.medidas) : undefined,
      inercia: mesero?.medidas?.inercia && !mesero.roto ? resumenDeInercia(mesero.medidas.inercia) : undefined,
      sha: sha.slice(0, 8),
      enlace: job.html_url,
      conclusion: job.conclusion,
      minutos: Math.round((Date.parse(job.completed_at) - Date.parse(job.started_at)) / 6000) / 10,
      guion_s: Math.round(((s) => (s ? (Date.parse(s.completed_at) - Date.parse(s.started_at)) / 1000 : 0))(job.steps?.find((p) => p.name === 'El guion'))),
      comprobaciones: comprobaciones(datos),
      campanas: campanasDe(dir, datos),
      deslizada: deslizadaDe(datos),
      cancela: canceladosDe(datos),
    });
  }
}
/** De lo guardado antes de anotar la conclusión, se le pregunta a GitHub una vez y queda escrita. */
const corridaDe = (t) => Number(/runs\/(\d+)/.exec(t.enlace)[1]);
const sinConclusion = [...new Set(trabajos.filter((t) => !t.conclusion).map(corridaDe))];
for (const corrida of sinConclusion)
  for (const job of trabajosDe(corrida)) for (const t of trabajos.filter((t) => t.enlace === job.html_url)) t.conclusion = job.conclusion;
/** Una frase que las corridas dejaron escrita y que ningún trabajo sostiene. */
for (const t of trabajos) for (const c of t.comprobaciones) if (typeof c.detalle === 'string') c.detalle = c.detalle.replace(/\.? Nunca estuvo: igual en e3105f85, sin T-4\.145, el 30 de diciembre de 2026/, '');

/** Un trabajo que ya no está en la matriz va junto al que más se le parece (`ios-nota-arreglada`, con `ios-nota`). */
const orden = Object.keys(TRABAJOS);
const lugar = (id) => orden.indexOf(orden.filter((o) => id.startsWith(o)).sort((a, b) => b.length - a.length)[0]);
const cual = (t) => Number(/job\/(\d+)/.exec(t.enlace)[1]);
trabajos.sort((a, b) => lugar(a.id) - lugar(b.id) || a.id.localeCompare(b.id) || corridaDe(a) - corridaDe(b) || cual(a) - cual(b));
if (corridas.length || sinConclusion.length) writeFileSync(DATOS, `${JSON.stringify(trabajos, null, 1)}\n`);

const celda = (t) => String(t).replaceAll('|', '\\|').replaceAll('\n', ' ');
const ids = [...new Set(trabajos.map((t) => t.id))].filter((id) => !RETIRADOS[id]);
const comprobo = (t) => t.comprobaciones.some((c) => c.nombre !== 'el guion llegó al final');
/** La última corrida de cada trabajo, haya salido como haya salido: una mala no se tapa con la anterior. */
const ultimas = ids.map((id) => trabajos.filter((t) => t.id === id).at(-1));
/** Para los minutos y el costo, la última que corrió entera: una que se cayó al empezar no dice cuánto tarda. */
const enteras = ids.map((id) => trabajos.filter((t) => t.id === id && (t.cae ? cayoLoRoto(t.comprobaciones, t.cae).length : comprobo(t))).at(-1)).filter(Boolean);
/** Una vuelta: lo que corre sin pedir nada por su nombre. */
const vuelta = enteras.filter((t) => !t.aparte && TRABAJOS[t.id]);
const color = (t) => (t.conclusion === 'success' ? 'verde' : t.conclusion === 'cancelled' ? 'cancelada' : 'rojo');
/** El nombre con su enlace y, si se repitió, cómo acabó cada corrida anterior. */
const conHistoria = (t) => {
  const antes = trabajos.filter((x) => x.id === t.id && x !== t);
  return `[${celda(t.que)}](${t.enlace})${antes.length ? `<br>Antes: ${antes.map((x) => `[${color(x)}](${x.enlace})`).join(', ')}` : ''}`;
};
/** Lo que medido dice de la última corrida de un trabajo que no es control. */
const filasDe = (t) => {
  const filas = enCorto(t).map((c) => [c.nombre, c.bien === null ? (c.sinDato ? '**No se midió**' : c.sinJuzgar ? 'Medido, sin juzgar' : 'No probado') : c.bien ? 'Sí' : '**No**', c.detalle || '—']);
  if (!comprobo(t) && t.conclusion === 'success' && (t.letra || t.inercia || t.animacion)) filas.unshift(['Es una medida: no juzga', '—', 'sus cifras están en las tablas de medidas']);
  else if (!comprobo(t)) filas.unshift(['**No comprobó nada**', '—', t.comprobaciones.map((c) => c.detalle).join(' ') || `el trabajo acabó en ${color(t)}`]);
  else if (t.conclusion !== 'success' && !t.comprobaciones.some((c) => c.bien === false || c.sinDato)) filas.unshift(['**El trabajo acabó en rojo sin una comprobación en rojo**', '—', '—']);
  return filas.map(([nombre, bien, detalle], i) => `| ${i ? '' : conHistoria(t)} | ${celda(nombre)} | ${bien} | ${celda(detalle)} |`);
};
/** Lo de un control en su última corrida: si no cayó lo que se rompió, se dice. */
const controlDe = (t) => {
  const rojas = t.comprobaciones.filter((c) => c.bien === false && c.nombre !== 'el guion llegó al final').map((c) => celda(`${c.nombre}: ${c.detalle || 'no'}`));
  if (t.conclusion === 'success' && cayoLoRoto(t.comprobaciones, t.cae).length) return rojas.join('<br>');
  const sinMedir = t.comprobaciones.filter((c) => c.sinDato && c.nombre.includes(t.cae)).map((c) => celda(`no se midió «${c.nombre}» (${c.detalle})`));
  return [`**El control no cuenta: no cayó «${celda(t.cae)}»**`, ...sinMedir, ...rojas].join('<br>');
};
const suma = (sistema) => vuelta.filter((t) => t.id.startsWith(sistema)).reduce((s, t) => s + t.minutos, 0);
const entero = (n) => n.toFixed(0);
/** Dólares por minuto de cada máquina (docs.github.com, «Actions runner pricing», 26 de diciembre de 2026). Redondea hacia arriba cada trabajo. */
const PRECIO = { ios: 0.062, android: 0.006 };
const cuesta = (lista) => lista.reduce((s, t) => s + Math.ceil(t.minutos) * PRECIO[t.id.split('-')[0]], 0);
const [costo, corta] = [cuesta(vuelta), cuesta(vuelta.filter((t) => t.corta))];
const cuantas = (n) => (n < 1 ? 'no alcanzan para una' : `alcanzan para ${Math.floor(n)}`);
/** Lo que tarda por el reloj: cinco Macs a la vez, cada una toma el siguiente iPhone al terminar; los Android van todos juntos. */
const macs = [0, 0, 0, 0, 0];
for (const t of vuelta.filter((t) => t.id.startsWith('ios'))) macs[macs.indexOf(Math.min(...macs))] += t.minutos;
const reloj = Math.max(...macs, ...vuelta.filter((t) => t.id.startsWith('android')).map((t) => t.minutos));
/** Lo que trae al mes el plan gratis de GitHub, en dólares (docs.github.com, «GitHub Actions billing», 26 de diciembre de 2026). */
const PLAN_GRATIS = 12;
const cifras = [
  `- **Cuánto tarda una vuelta completa:** cerca de ${entero(reloj)} minutos por el reloj, sin que nadie la mire. Son ${vuelta.length} pruebas y ${entero(suma('ios') + suma('android'))} minutos de máquina.`,
  `- **Cuánto costaría con el repositorio privado (B12):** ${costo.toFixed(2)} dólares por vuelta. Hoy, nada. Los ${PLAN_GRATIS} dólares al mes del plan gratis ${cuantas(PLAN_GRATIS / costo)}, y de ahí sale también la CI de siempre.`,
  `- **La vuelta corta:** todo lo de Android y ${vuelta.filter((t) => t.corta && t.id.startsWith('ios')).length} pruebas de iPhone, ${corta.toFixed(2)} dólares. Casi todo el costo es de las Mac.`,
];
/** Deslizar una hoja son decenas de comprobaciones iguales: se escriben las que fallaron y cuántas no. */
function enCorto(t) {
  const bien = t.comprobaciones.filter((c) => c.bien);
  if (!t.id.includes('hoja') || bien.length < 8) return t.comprobaciones;
  return [...t.comprobaciones.filter((c) => !c.bien), { nombre: `las otras ${bien.length}`, bien: true, detalle: 'la lista de cada una, en el `.json`' }];
}
const tramo = (lista) => (lista.length ? `${(Math.min(...lista) / 1000).toFixed(2)} a ${(Math.max(...lista) / 1000).toFixed(2)} s` : '—');
/** Cada corrida con registro, no sólo la última: para saber si una campana falta a veces hacen falta todas. */
const conCampanas = trabajos.filter((t) => t.campanas?.length && !t.cae);
const retrasos = conCampanas.flatMap((t) => t.campanas.filter((c) => c.pedida !== null && c.grabada !== null).map((c) => c.grabada - c.pedida));
const enFuera = ({ rondas, fuera }) => (fuera.length ? `${fuera.length} de ${rondas} (desde la ${fuera[0]}.ª)` : `ninguna de ${rondas}`);
/**
 * La vuelta del 30 de diciembre (T-4.139) frente a la del 27 (T-4.100): por cada prueba de aquélla, cómo acabó su trabajo
 * en GitHub entonces y en la última corrida de ésta. De un rojo que siga, quién lo tiene.
 */
const VUELTA = { antes: 52014073891, desde: 52667504485, hasta: 52741805992 };
const EL_ICONO = 'Carta: el ícono puesto desde la entrada del personal abre la portada de quien come. Lo arregla [T-4.159](../plan/04_Fases_y_Tareas.md)';
/** El dueño va por comprobación, no por trabajo: otra que salga en rojo en el mismo trabajo no hereda el de la primera. */
const DUENOS = {
  'ios-personal': {
    'el ícono guarda la app del personal': EL_ICONO,
    'el ícono abre la entrada del personal': EL_ICONO,
    'en la segunda visita, con el worker, el ícono guarda la app del personal': EL_ICONO,
  },
};
/** Lo que cambió entre las dos vueltas y puede explicar un verde. */
const CAMBIO_LA_VARA = { 'android-avisos': 'el límite de espera en sueño profundo pasó de 1 a 4 minutos (T-4.111)' };
const celdaDe = (t) => (t ? `[${t.conclusion === 'success' ? 'Verde' : '**Rojo**'}](${t.enlace})` : 'Sin correr');
const duenoDe = (t) => {
  const rojas = t.comprobaciones.filter((c) => c.bien === false || c.sinDato);
  if (!rojas.length) return '**sin dueño** (sin una comprobación en rojo)';
  const porDueno = new Map();
  for (const c of rojas) {
    const dueno = DUENOS[t.id]?.[c.nombre] ?? '**sin dueño**';
    porDueno.set(dueno, [...(porDueno.get(dueno) ?? []), c.nombre]);
  }
  return [...porDueno].map(([dueno, nombres]) => `${dueno} (${nombres.map((n) => `«${n}»`).join(', ')})`).join('<br>');
};
const comparadas = trabajos
  .filter((t) => corridaDe(t) === VUELTA.antes)
  .map((antes) => {
    const suyas = trabajos.filter((t) => t.id === antes.id && corridaDe(t) >= VUELTA.desde && corridaDe(t) <= VUELTA.hasta);
    return { antes, ahora: suyas.at(-1), suyas };
  });
const verdes = (lista) => lista.filter((t) => t?.conclusion === 'success').length;
const vueltaTabla = comparadas.length
  ? [
      `El 27 de diciembre: ${verdes(comparadas.map((c) => c.antes))} en verde y ${comparadas.length - verdes(comparadas.map((c) => c.antes))} en rojo de ${comparadas.length}. El 30: ${verdes(comparadas.map((c) => c.ahora))} en verde y ${comparadas.filter((c) => c.ahora).length - verdes(comparadas.map((c) => c.ahora))} en rojo${comparadas.some((c) => !c.ahora) ? `, ${comparadas.filter((c) => !c.ahora).length} sin correr` : ''}.`,
      '',
      '| Prueba | 27 de diciembre | 30 de diciembre (la última) | Cada corrida del 30 | Dueño del rojo de hoy |',
      '|---|---|---|---|---|',
      ...comparadas.map(({ antes, ahora, suyas }) => `| ${celda(antes.que)}${CAMBIO_LA_VARA[antes.id] ? ' †' : ''} | ${celdaDe(antes)} | ${celdaDe(ahora)} | ${suyas.map((t) => `[${color(t)}](${t.enlace})`).join(', ') || '—'} | ${ahora && ahora.conclusion !== 'success' ? celda(duenoDe(ahora)) : '—'} |`),
      ...comparadas
        .filter((c) => CAMBIO_LA_VARA[c.antes.id] && c.ahora?.conclusion === 'success' && c.antes.conclusion !== 'success')
        .flatMap(({ antes }) => {
          const hoy = verdes(comparadas.map((c) => c.ahora));
          const conVara = comparadas.filter((c) => c.ahora).length - hoy;
          return ['', `† ${celda(antes.que)}: ${CAMBIO_LA_VARA[antes.id]}. Con el criterio del 27, el 30 serían ${hoy - 1} en verde y ${conVara + 1} en rojo.`];
        }),
    ]
  : ['Sin datos de la vuelta del 27.'];
/** La última corrida de cada trabajo que dejó un resumen de esa clase. */
const conResumen = (clase) => [...new Set(trabajos.filter((t) => t[clase]).map((t) => t.id))].map((id) => trabajos.filter((t) => t.id === id && t[clase]).at(-1));
const tramoPx = (lista) => (lista.length ? `${Math.min(...lista)} a ${Math.max(...lista)}` : '—');
const referencias = [
  '| Medida | Lo que salió |',
  '|---|---|',
  ...conResumen('inercia').map(({ que, enlace, inercia }) => `| [${celda(que)}](${enlace}) | Con tres pedidos, en las ${inercia.conTres.length} de ${inercia.vueltas} vueltas en que a la lista aún le faltaba tramo: siguió ${tramoPx(inercia.conTres.map((v) => v.resto))} px de ${tramoPx(inercia.conTres.map((v) => v.quedaba))}. Con el dedo puesto, lo leído se fue ${mediana(inercia.dedo)} px (mediana; cada vuelta: ${inercia.dedo.join(', ')}). |`),
  ...conResumen('animacion').map(({ que, enlace, animacion }) => `| [${celda(que)}](${enlace}) | De visible a \`visibility: hidden\`, con demora y 1 ms: quedaron a la vista ${animacion.quedaronALaVista} de ${animacion.cajas} (avance al acabar: ${animacion.avance ?? 'sin dato'}). La ayuda de Carta, que va al revés: ${animacion.ayuda.map((a) => `${a.como}, ${a.pintado} de ${a.veces}`).join('; ')}. |`),
];
const PANTALLAS_DE_LETRA = { 'mi-orden': 'Mi orden', 'cerrar-mi-cuenta': 'Cerrar mi cuenta', 'mesas-personal': 'Mesas', 'menu-panel': 'Panel', 'control-sin-pedir': 'Control sin pedirla', 'control-pidiendo': 'Control pidiéndola', 'control-suelta': 'Control sin `text-size-adjust`' };
const celdaDeLetra = (p) => (!p || p.error || !p.comparables ? 'sin medir' : p.crecieron ? `${p.crecieron} de ${p.comparables} (×${p.de.toFixed(2)} a ×${p.a.toFixed(2)})` : `ninguno de ${p.comparables}`);
const letraTabla = [
  `| Teléfono y ajuste | Raíz | ${Object.values(PANTALLAS_DE_LETRA).join(' | ')} |`,
  `|---|---|${Object.keys(PANTALLAS_DE_LETRA).map(() => '---').join('|')}|`,
  ...conResumen('letra').flatMap(({ que, enlace, letra }) =>
    Object.entries(letra).map(([ajuste, p]) => `| [${celda(que)}](${enlace}), \`${ajuste}\` | ${p['mi-orden']?.raiz ?? '—'} | ${Object.keys(PANTALLAS_DE_LETRA).map((nombre) => celdaDeLetra(p[nombre])).join(' | ')} |`),
  ),
];

const tablas = {
  referencias,
  letra: letraTabla,
  vuelta: vueltaTabla,
  cifras,
  cancela: [
    '| Toques cancelados | A · el menú de Carta | B · ajena, un solo botón | C · ajena, larga, con barra fija y carrusel | D · el menú sin carrusel |',
    '|---|---|---|---|---|',
    ...trabajos.filter((t) => t.cancela).map((t) => `| [${celda(t.que)}](${t.enlace}) | ${[...'ABCD'].map((c) => `${t.cancela[c].cancelados} de ${t.cancela[c].toques}`).join(' | ')} |`),
  ],
  deslizada: [
    '| Corrida | Confirmando con el teclado abierto | Cerrándolo antes |',
    '|---|---|---|',
    ...trabajos.filter((t) => t.deslizada && !t.cae).map((t) => `| [${celda(t.que)}](${t.enlace}) | ${enFuera(t.deslizada.abierto)} | ${enFuera(t.deslizada.cerrado)} |`),
  ],
  campanas: [
    '| Corrida | Comandas | La página pidió el tono | Grabadas una vez | Pidió el tono a los | Se grabó a los |',
    '|---|---|---|---|---|---|',
    ...conCampanas.map((t) => {
      const [pedidas, grabadas] = [t.campanas.filter((c) => c.pedida !== null || c.sinHora), t.campanas.filter((c) => c.veces === 1)];
      return `| [${celda(t.que)}](${t.enlace}) | ${t.campanas.length} | ${pedidas.length} | ${grabadas.length} | ${tramo(t.campanas.map((c) => c.pedida).filter((v) => v !== null))} | ${tramo(grabadas.map((c) => c.grabada))} |`;
    }),
    '',
    retrasos.length ? `El grabador del emulador oyó cada tono después de que la página lo pidió: mediana de ${mediana(retrasos)} ms, de ${Math.min(...retrasos)} a ${Math.max(...retrasos)} (${retrasos.length} campanas).` : 'Sin campanas medidas.',
  ],
  cifras2: cifras,
  medido: [
    '| Prueba | Qué comprobó | ¿Bien? | Lo que midió |',
    '|---|---|---|---|',
    ...ultimas.filter((t) => !t.cae).flatMap(filasDe),
  ],
  controles: [
    '| Control | Qué salió en rojo |',
    '|---|---|',
    ...ultimas.filter((t) => t.cae).map((t) => `| ${conHistoria(t)} | ${controlDe(t)} |`),
  ],
  minutos: [
    '| Prueba | Minutos del trabajo entero | De ellos, el guion | Corridas |',
    '|---|---|---|---|',
    ...enteras.map((t) => `| ${celda(t.que)}${t.aparte ? ' (aparte)' : ''} | ${t.minutos.toFixed(1)} | ${(t.guion_s / 60).toFixed(1)} | ${trabajos.filter((x) => x.id === t.id).length} |`),
    `| **Una vuelta de todo** | **${entero(suma('ios') + suma('android'))}** (${entero(suma('ios'))} de Mac y ${entero(suma('android'))} de Linux) | | |`,
    '',
    'Lo que dice «aparte» sólo corre si se pide por su nombre.',
  ],
};
let texto = readFileSync(informe, 'utf8');
for (const [nombre, lineas] of Object.entries(tablas)) {
  const bloque = new RegExp(`(<!-- tabla:${nombre} -->\\n)[\\s\\S]*?(<!-- /tabla:${nombre} -->)`);
  if (!bloque.test(texto)) throw new Error(`Al informe le falta el bloque «tabla:${nombre}».`);
  texto = texto.replace(bloque, (_, a, z) => `${a}\n${lineas.join('\n')}\n\n${z}`);
}
writeFileSync(informe, texto);
console.log(`${trabajos.length} trabajos de ${corridas.length} corridas; ${ultimas.length} pruebas con resultado.`);
