#!/usr/bin/env node
/**
 * Las tablas del informe de T-4.111, sacadas de los `red.json` de cada corrida: ninguna cifra va a mano.
 *
 * Uso: `node pruebas/telefonos/red-informe.mjs <carpeta de artefactos> <informe.md> <id de corrida>…`. En la carpeta van los
 * artefactos de cada corrida, descomprimidos en `<id de corrida>/<id del trabajo>/`. Los enlaces de cada trabajo los da
 * GitHub (`gh api`). Guarda lo medido, resumido, en un `.json` junto al informe (los artefactos se borran a los 14 días) y
 * rehace los bloques entre `<!-- tabla:… -->` y `<!-- /tabla:… -->`. Sin corridas (`- <informe.md>`), con lo ya guardado.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { TRABAJOS } from './matriz.mjs';
import { porQueNoVale, resumida } from './red-reglas.mjs';

const [carpeta, informe, ...corridas] = process.argv.slice(2);
if (!informe) throw new Error('Uso: red-informe.mjs <carpeta de artefactos> <informe.md> <id de corrida>…');
const DATOS = informe.replace(/\.md$/, '.json');
const gh = (ruta) => JSON.parse(execFileSync('gh', ['api', `repos/klvinlopez/carta/${ruta}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));

/**
 * Del registro del servidor, las tandas de peticiones que nadie contestó sin contar las de la API (el menú): fotos y
 * `sw.js`. Con la red callada y la copia a la vista hay una tanda por vuelta.
 */
function sinContestar(registro) {
  const tandas = [];
  let antes = -Infinity;
  for (const linea of registro.split('\n')) {
    const m = /^(\S+) \S+ GET (\S+) → sin respuesta/.exec(linea);
    if (!m || m[2].startsWith('/api/') || m[2] === '/silencio') continue; // `/silencio` la manda el guion, no el teléfono
    const t = Date.parse(m[1]);
    if (t - antes > 25_000) tandas.push([]);
    tandas.at(-1).push(m[2].endsWith('.webp') ? 'una foto' : `\`${m[2]}\``);
    antes = t;
  }
  return tandas;
}

const guardado = existsSync(DATOS) ? JSON.parse(readFileSync(DATOS, 'utf8')) : [];
const trabajos = guardado.filter((t) => !corridas.includes(t.corrida));
for (const corrida of corridas) {
  const { head_sha: sha } = gh(`actions/runs/${corrida}`);
  const { jobs } = gh(`actions/runs/${corrida}/jobs?per_page=100`);
  for (const id of readdirSync(join(carpeta, corrida))) {
    const archivo = join(carpeta, corrida, id, 'red.json');
    if (!existsSync(archivo)) continue;
    const datos = JSON.parse(readFileSync(archivo, 'utf8'));
    const conCopiaCallada = datos.vueltas.filter((v) => v.forma === 'con-copia' && v.caso.startsWith('callada')).length;
    const tandas = conCopiaCallada ? sinContestar(readFileSync(join(carpeta, corrida, id, 'peticiones.txt'), 'utf8')) : null;
    // Una vuelta descartada ya con la red callada deja su tanda en el registro y no está en `vueltas`: no se sabe cuál
    // sobra. No se tira la corrida: ese trabajo se queda sin esa cuenta y la tabla lo dice.
    const colgadas = tandas && tandas.length !== conCopiaCallada ? { tandas: tandas.length, vueltas: conCopiaCallada } : tandas;
    const job = jobs.find((j) => j.name.endsWith(` · ${TRABAJOS[id]?.que}`));
    if (!job) throw new Error(`La corrida ${corrida} no tiene el trabajo ${id}.`);
    trabajos.push({
      corrida,
      id,
      sha: sha.slice(0, 8),
      enlace: job.html_url,
      conclusion: job.conclusion,
      parte: datos.parte,
      rama: datos.rama,
      equipo: { android: datos.equipo.android, chrome: datos.equipo.chrome },
      controles: datos.resultados,
      invalidas: datos.invalidas,
      vueltas: datos.vueltas.map(resumida),
      colgadas,
    });
  }
}
trabajos.sort((a, b) => a.corrida.localeCompare(b.corrida) || a.id.localeCompare(b.id));
if (corridas.length) writeFileSync(DATOS, `${JSON.stringify(trabajos)}\n`);

/** Los trabajos que comparan el arreglo de T-4.123 con `master` van en su sección: las de T-4.111 no se mezclan con ellos. */
const esDelArreglo = (t) => t.id.startsWith('android-red-arreglo');
/** Los trabajos que mira la tabla que se esté armando. */
let mirados = trabajos.filter((t) => !esDelArreglo(t));

// ── Las tablas ────────────────────────────────────────────────────────────────────────────────────────────────────

const CASO = {
  'sin-cambio': 'Nada cambia (control)',
  'avion-1': 'Modo avión 1 s',
  'avion-5': 'Modo avión 5 s',
  'wifi-a-datos': 'WiFi → datos',
  'datos-a-wifi': 'Datos → WiFi',
  'wifi-apagado': 'WiFi apagado y encendido, sin datos',
  'callada-5': 'Red callada 5 s',
  'callada-20': 'Red callada 20 s',
};
const FORMA = { 'sin-copia': 'Sin copia del menú', 'con-copia': 'Con worker y copia' };
const orden = Object.keys(CASO);
const mediana = (l) => {
  const s = l.filter((x) => x !== null && x !== undefined).sort((a, b) => a - b);
  return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null;
};
const hay = (x) => x !== null && x !== undefined;
const seg = (ms) => (hay(ms) ? `${(ms / 1000).toFixed(1)} s` : '—');
/** Si no salen todas las vueltas, la cifra lo dice: una mediana sola parece igual de buena que la de todas. */
const deCuantas = (texto, con, total) => (con === 0 ? '—' : con < total ? `${texto}, de ${con} de ${total}` : texto);
const contar = (lista) => {
  const n = new Map();
  for (const x of lista) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]).map(([x, c]) => `${x} ×${c}`).join(' · ') || '—';
};
const como = (u) => (!u ? 'no se vio' : `${u.como}${u.copia ? ' con la copia' : ''}${u.como === 'falló' && u.error ? ` \`${u.error}\`` : ''}`);
const conMs = (lista) => {
  const vistos = lista.filter(Boolean);
  const grupos = new Map();
  for (const u of vistos) grupos.set(como(u), [...(grupos.get(como(u)) ?? []), u.ms]);
  const partes = [...grupos].map(([nombre, ms]) => `${nombre} ${ms.length}${ms.some((x) => x !== null) ? ` (${seg(mediana(ms))})` : ''}`);
  if (vistos.length < lista.length) partes.push(`no se vio ${lista.length - vistos.length}`);
  return partes.join(' · ') || '—';
};
const tabla = (cabeza, filas) => (filas.length ? [`| ${cabeza.join(' | ')} |`, `|${cabeza.map(() => '---').join('|')}|`, ...filas.map((f) => `| ${f.join(' | ')} |`)].join('\n') : '_No medido._');

/** Las vueltas de una parte, juntas por lo que se diga, en el orden de los casos; cada grupo con su corrida. */
function grupos(parte) {
  const por = new Map();
  for (const t of mirados.filter((t) => t.parte === parte))
    for (const v of t.vueltas) {
      const clave = `${orden.indexOf(v.caso)}|${v.forma}|${t.rama ?? ''}|${t.corrida}`;
      if (!por.has(clave)) por.set(clave, { caso: v.caso, forma: v.forma, rama: t.rama, enlace: t.enlace, corrida: t.corrida, vueltas: [] });
      por.get(clave).vueltas.push(v);
    }
  return [...por.values()].sort((a, b) => orden.indexOf(a.caso) - orden.indexOf(b.caso) || b.forma.localeCompare(a.forma) || String(a.rama).localeCompare(String(b.rama)));
}
const enlace = (g) => `[corrida](${g.enlace})`;

const peticion = (lista) =>
  tabla(
    ['Caso', 'Forma', 'Vueltas', 'La petición del menú de la página (mediana desde que volvió la red)', 'La del worker', 'Una petición sin plazo propio', ''],
    lista.map((g) => [CASO[g.caso], FORMA[g.forma] + (g.rama ? ` · ${codigo(g.rama)}` : ''), g.vueltas.length, conMs(g.vueltas.map((v) => v.menu)), g.forma === 'con-copia' ? conMs(g.vueltas.map((v) => v.worker)) : '—', conMs(g.vueltas.map((v) => v.sonda)), enlace(g)]),
  );
const vistos = (lista) =>
  tabla(
    ['Caso', 'Forma', 'Código', 'Sin red (mediana)', 'Red antes → después', 'Avisos que recibió la página (en cuántas vueltas)', 'La retenida, en el servidor', 'Peticiones del menú que llegaron (por vuelta)'],
    lista.map((g) => {
      const tipos = g.vueltas.flatMap((v) => [...new Set((v.avisos ?? []).map((a) => a[1]))]);
      const retenidas = g.vueltas.map((v) => v.servidor.find((p) => p.retenida));
      return [
        CASO[g.caso],
        FORMA[g.forma],
        codigo(g.rama),
        seg(mediana(g.vueltas.map((v) => v.msSinRed))),
        contar(g.vueltas.map((v) => (v.red?.[0] ? `${v.red[0]} → ${v.red[1]}` : '—'))),
        contar(tipos),
        contar(retenidas.map((p) => (!p ? 'no llegó' : p.completa ? 'se entregó entera' : p.cerrada !== null ? 'se cerró sin entregarse' : 'seguía abierta'))),
        contar(g.vueltas.map((v) => `${v.servidor.length}`)),
      ];
    }),
  );
/** El frontend de la rama de la corrida es el de `master`: la tarea no lo toca. */
const NOMBRE_DE_RAMA = { d7916217: 'PR 248 ', '0c37928e': 'T-4.123 ' };
const codigo = (rama) => (rama ? `${NOMBRE_DE_RAMA[rama.slice(0, 8)] ?? ''}(\`${rama.slice(0, 8)}\`)` : '`master`');
const persona = (lista) =>
  tabla(
    ['Caso', 'Código', 'Vueltas', 'De volver la red a ver el menú: mediana', 'Desde el cambio: mediana', 'El menú que se vio llegó de', 'Cada vuelta, de menor a mayor (s)', 'No se vio en 90 s', 'Peticiones del menú que llegaron tras el cambio (por vuelta)', 'Con el worker al mando', ''],
    lista.map((g) => {
      const visto = g.vueltas.filter((v) => hay(v.msHastaElMenu));
      const ms = visto.map((v) => v.msHastaElMenu).sort((a, b) => a - b);
      const desdeElCambio = `${(mediana(visto.map((v) => v.msDesdeElCambio)) / 1000).toFixed(2)} s`;
      const deDonde = visto.map((v) => {
        const ultima = v.delMenu.filter((u) => u.como === 'contestó').at(-1);
        return !ultima ? 'ninguna parte' : ultima.copia ? 'la copia' : 'el servidor';
      });
      return [CASO[g.caso], codigo(g.rama), g.vueltas.length, deCuantas(seg(mediana(ms)), visto.length, g.vueltas.length), deCuantas(desdeElCambio, visto.length, g.vueltas.length), contar(deDonde), ms.map((x) => (x / 1000).toFixed(1)).join(' · ') || '—', g.vueltas.length - ms.length, contar(g.vueltas.map((v) => `${v.pedidasDespues}`)), g.vueltas.filter((v) => v.controlada).length, enlace(g)];
    }),
  );

/** Más de esto, desde que vuelve la red, se cuenta aparte (la demora puesta a cada petición es de 3 s). */
const LENTA_MS = 10_000;
const lenta = (v, masDe = LENTA_MS) => !hay(v.msHastaElMenu) || v.msHastaElMenu > masDe;
const SIN_MENU = 'no se vio en 90 s';
/** Las vueltas lentas en que hubo aviso de la red, contadas paso a paso: en la red callada no hay ninguno y son todas. */
function lentas(masDe = LENTA_MS) {
  const filas = grupos(2)
    .filter((g) => !g.caso.startsWith('callada'))
    .flatMap((g) =>
      g.vueltas
        .filter((v) => lenta(v, masDe))
        .map((v) => {
          const [enCamino, ...siguientes] = v.delMenu.slice(1);
          const acaba = (u) => (!u || u.tardo === null || u.salio === null ? null : u.salio + u.tardo);
          const online = v.avisos.find((a) => a[1] === 'online')?.[0];
          // En milisegundos: lo que importa es cuál de los dos llegó antes, y se llevan decenas.
          const fue = acaba(enCamino) === null ? como(enCamino) : `${como(enCamino)} a los ${acaba(enCamino)} ms`;
          return [CASO[g.caso], codigo(g.rama), hay(v.msHastaElMenu) ? seg(v.msHastaElMenu) : SIN_MENU, hay(online) ? `${online} ms` : '—', fue, siguientes.map((u) => `sale a los ${seg(u.salio)}: ${como(u)}`).join(' → ') || '—', enlace(g)];
        }),
    );
  return tabla(['Caso', 'Código', 'Al menú, desde que vuelve la red', '`online`, desde el cambio', 'La que iba en camino, desde el cambio', 'Las siguientes, desde el cambio', ''], filas);
}

/** Si el menú siguiente sale antes de este plazo desde que hubo fallo y `online`, se reintentó al momento. */
const AL_MOMENTO_MS = 1000;
/**
 * El menú que iba en camino y falló, en la página: si Chrome lo dio antes o después de `online`, y si la app volvió a
 * pedir al momento. Cancelado por la app no es un fallo. Parte 1 (sin copia: la primera carga) y parte 2 (el reintento).
 */
function orden_del_fallo() {
  const filas = [1, 2].flatMap((parte) =>
    grupos(parte)
      .filter((g) => g.forma === 'sin-copia')
      .map((g) => {
        const fallos = g.vueltas.flatMap((v) => {
          const [enCamino, siguiente] = parte === 2 ? v.delMenu.slice(1) : v.delMenu;
          const online = v.avisos.find((a) => a[1] === 'online')?.[0];
          if (online === undefined || enCamino?.como !== 'falló' || /ABORTED/.test(enCamino.error ?? '')) return [];
          const acaba = enCamino.salio + enCamino.tardo;
          return [{ despues: acaba - online, alMomento: Boolean(siguiente) && siguiente.salio - Math.max(acaba, online) < AL_MOMENTO_MS }];
        });
        const antes = fallos.filter((f) => f.despues <= 0);
        const despues = fallos.filter((f) => f.despues > 0).sort((a, b) => a.despues - b.despues);
        const cuantas = (l) => (l.length ? `${l.filter((f) => f.alMomento).length} de ${l.length}` : '—');
        return fallos.length
          ? [CASO[g.caso], codigo(g.rama), parte, fallos.length, cuantas(antes), cuantas(despues), despues.map((f) => `${f.despues} ms: ${f.alMomento ? 'sí' : 'no'}`).join(' · ') || '—', enlace(g)]
          : null;
      })
      .filter(Boolean),
  );
  return tabla(['Caso', 'Código', 'Parte', 'Fallaron', 'Falló antes de `online`: volvió a pedir al momento', 'Falló después: volvió a pedir al momento', 'Cada una de las de después', ''], filas);
}

/** Red callada en la parte 2: lo que tarda en llegar al servidor el intento que sale tras cortar el que iba en camino. */
function tercero() {
  return tabla(
    ['Código', 'Vueltas', 'De salir de la página el tercer intento a llegar al servidor: mediana (mín – máx)', ''],
    grupos(2)
      .filter((g) => g.caso === 'callada-5')
      .map((g) => {
        const ms = g.vueltas.flatMap((v) => {
          const sale = v.delMenu[2]?.salio;
          const llego = v.servidor.find((p) => p.llego >= sale - 50)?.llego;
          return llego === undefined ? [] : [llego - sale];
        });
        return [codigo(g.rama), ms.length < g.vueltas.length ? `${ms.length} de ${g.vueltas.length}` : ms.length, ms.length ? `${seg(mediana(ms))} (${seg(Math.min(...ms))} – ${seg(Math.max(...ms))})` : '—', enlace(g)];
      }),
  );
}

/** La pregunta de la tarea, por caso: contestó, falló o se quedó colgada. Que la app la corte a los 15 s es colgada. */
function resumen() {
  const por = new Map();
  for (const t of mirados.filter((t) => t.parte === 1))
    for (const v of t.vueltas) {
      const clave = `${v.caso}|${t.rama ?? ''}`;
      if (!por.has(clave)) por.set(clave, { caso: v.caso, rama: t.rama, vueltas: [] });
      por.get(clave).vueltas.push(v);
    }
  const tres = (lista) => {
    const vistas = lista.filter(Boolean);
    const cuentas = ['contestó', 'falló'].map((c) => vistas.filter((u) => u.como === c).length).concat(vistas.filter((u) => u.como !== 'contestó' && u.como !== 'falló').length).join(' / ');
    return vistas.length < lista.length ? `${cuentas} · no se vio ${lista.length - vistas.length}` : cuentas;
  };
  return tabla(
    ['Caso', 'Código', 'Petición sin plazo: contestó / falló / colgada', 'Menú sin copia: contestó / falló / colgada', 'Con `offline` u `online` en la página'],
    [...por.values()].sort((a, b) => orden.indexOf(a.caso) - orden.indexOf(b.caso) || String(a.rama).localeCompare(String(b.rama))).map((g) => {
      const vs = g.vueltas;
      return [CASO[g.caso], codigo(g.rama), tres(vs.map((v) => v.sonda)), tres(vs.filter((v) => v.forma === 'sin-copia').map((v) => v.menu)), `${vs.filter((v) => (v.avisos ?? []).some((a) => a[1] === 'offline' || a[1] === 'online')).length} de ${vs.length}`];
    }),
  );
}

/** Con la copia a la vista y la red callada: lo que la página siguió pidiendo y cuánto de ello llegó al servidor. */
function calladaConCopia() {
  const rango = (l, f) => (Math.min(...l) === Math.max(...l) ? f(l[0]) : `${f(Math.min(...l))} – ${f(Math.max(...l))}`);
  return tabla(
    ['Caso', 'Código', 'Vueltas', 'Veces que la página volvió a pedir el menú (por vuelta)', 'Llegaron al servidor, además de la retenida', 'De la llegada de la retenida a la última de esas peticiones', ''],
    grupos(1)
      .filter((g) => g.forma === 'con-copia' && g.caso.startsWith('callada'))
      .map((g) => {
        const con = g.vueltas.filter((v) => v.delMenu.length && v.servidor.length);
        const vueltas = con.length < g.vueltas.length ? `${con.length} de ${g.vueltas.length}` : con.length;
        if (!con.length) return [CASO[g.caso], codigo(g.rama), vueltas, '—', '—', '—', enlace(g)];
        return [
          CASO[g.caso],
          codigo(g.rama),
          vueltas,
          rango(con.map((v) => v.delMenu.length - 1), String),
          con.reduce((n, v) => n + v.servidor.length - 1, 0),
          rango(con.map((v) => Math.max(...v.delMenu.map((u) => u.salio)) - v.servidor[0].llego), seg),
          enlace(g),
        ];
      }),
  );
}

/**
 * La red callada sin copia: cuándo la app deja de esperar (y la pantalla dice que no pudo) y cuándo llega el menú con su
 * reintento. Es la petición del menú de la parte 1, la primera carga; el menú se cuenta al llegar a la página.
 */
function calladaEspera() {
  const tres = (l) => {
    const con = l.filter(hay);
    return con.length ? `${seg(mediana(con))} (${seg(Math.min(...con))} – ${seg(Math.max(...con))})` : '—';
  };
  return tabla(
    ['Caso', 'Código', 'Vueltas', 'De mandar la petición a que la app la corta: mediana (mín – máx)', 'De volver la red a que llega el menú: mediana (mín – máx)', 'Sin menú 30 s después de volver la red', ''],
    grupos(1)
      .filter((g) => g.forma === 'sin-copia' && g.caso.startsWith('callada'))
      .map((g) => {
        const llego = g.vueltas.map((v) => v.delMenu.find((u) => u.como === 'contestó')?.ms).filter(hay);
        const corto = g.vueltas.map((v) => v.menu?.tardo).filter(hay);
        return [CASO[g.caso], codigo(g.rama), g.vueltas.length, deCuantas(tres(corto), corto.length, g.vueltas.length), tres(llego), g.vueltas.length - llego.length, enlace(g)];
      }),
  );
}

/** Por qué fue lenta cada vuelta de WiFi → datos, contado sobre las vueltas de cada versión. No es una frecuencia. */
function causas() {
  const gs = grupos(2).filter((g) => g.caso === 'wifi-a-datos');
  const causa = (v) => {
    if (!lenta(v)) return null;
    if (!hay(v.msHastaElMenu)) return 'sinMenu';
    const enCamino = v.delMenu[1];
    const online = v.avisos.find((a) => a[1] === 'online')?.[0];
    if (hay(enCamino?.tardo) && online < enCamino.salio + enCamino.tardo) return 'antes';
    return v.delMenu[2]?.como === 'falló' ? 'reintento' : 'otra';
  };
  const NOMBRES = {
    antes: '`online` llegó antes de que fallara lo que iba en camino, y se perdió',
    reintento: 'El reintento que salió al oír `online` falló, y no hubo otro aviso',
    otra: 'Otra',
    sinMenu: `El menú ${SIN_MENU}`,
  };
  return tabla(
    ['Causa de la vuelta lenta (WiFi → datos)', ...gs.map((g) => codigo(g.rama))],
    Object.entries(NOMBRES)
      .filter(([c]) => gs.some((g) => g.vueltas.some((v) => causa(v) === c)))
      .map(([c, nombre]) => [nombre, ...gs.map((g) => `${g.vueltas.filter((v) => causa(v) === c).length} de ${g.vueltas.length}`)]),
  );
}

/** Lo que había sin contestar con la red callada y la copia a la vista, además del menú y la petición sin plazo. */
function seis() {
  return tabla(
    ['Código', 'Vueltas con copia', 'Peticiones más sin contestar (por vuelta)', 'De qué eran', ''],
    mirados
      .filter((t) => t.colgadas)
      .map((t) => [
        codigo(t.rama),
        ...(Array.isArray(t.colgadas)
          ? [t.colgadas.length, contar(t.colgadas.map((c) => `${c.length}`)), contar(t.colgadas.flat())]
          : [t.colgadas.vueltas, 'no se puede saber', `el registro trae ${t.colgadas.tandas} tandas para ${t.colgadas.vueltas} vueltas`]),
        `[corrida](${t.enlace})`,
      ]),
  );
}

/** Parte 1: peticiones del menú posteriores a la primera que no acabaron, en vueltas en que la página oyó `online`. */
function despuesDeOnline() {
  return tabla(
    ['Trabajo', 'Vuelta del `.json` (desde 0)', 'Caso', 'Forma'],
    mirados
      .filter((t) => t.parte === 1)
      .flatMap((t) =>
        t.vueltas.flatMap((v, i) =>
          (v.avisos ?? []).some((a) => a[1] === 'online') && v.delMenu.slice(1).some((u) => u.como === 'colgada') ? [[`[${t.id}](${t.enlace})`, i, CASO[v.caso], FORMA[v.forma]]] : [],
        ),
      ),
  );
}

/** La petición sin plazo, vista por el depurador y por la página: cuánto se separan las horas de su final. */
function testigos() {
  const d = mirados.flatMap((t) => t.vueltas.map((v) => v.testigos)).filter((x) => x !== null && x !== undefined).map(Math.abs);
  return tabla(['Vueltas con las dos horas', 'Diferencia: mediana', 'Diferencia: máxima'], d.length ? [[d.length, `${mediana(d)} ms`, `${Math.max(...d)} ms`]] : []);
}

/** Las reglas con las que el guion descarta hoy una vuelta, pasadas por las guardadas. */
function reglas() {
  const todas = mirados.flatMap((t) => t.vueltas.map((v) => porQueNoVale(v, t.parte)));
  return tabla(['Vueltas guardadas', 'Las que hoy se descartarían'], [[todas.length, todas.filter(Boolean).length]]);
}

/**
 * T-4.123, con la copia a la vista: en cuántas vueltas llegó al servidor algo del menú además de la retenida, y en cuántas
 * la página recibió un menú que no era la copia. La última columna junta eso con lo que había colgado además (fotos y
 * `sw.js`, del registro del servidor): con HTTP/1.1 son las que ocupan las conexiones.
 */
function copiaArreglada() {
  const filas = mirados.flatMap((t) => {
    const suyas = t.vueltas.filter((v) => v.forma === 'con-copia' && v.caso.startsWith('callada'));
    return [...new Set(suyas.map((v) => v.caso))].map((caso) => {
      const con = suyas.map((v, i) => ({ v, colgadas: Array.isArray(t.colgadas) ? t.colgadas[i].length : null })).filter((x) => x.v.caso === caso);
      const llegaron = (x) => x.v.servidor.some((p) => !p.retenida);
      const delServidor = con.map((x) => x.v.delMenu.find((u) => u.como === 'contestó' && !u.copia)?.ms).filter(hay);
      const porColgadas = [...new Set(con.map((x) => x.colgadas))].sort().map((n) => {
        const l = con.filter((x) => x.colgadas === n);
        return `${n ?? '?'}: ${l.filter(llegaron).length} de ${l.length}`;
      });
      return {
        caso,
        rama: t.rama,
        celdas: [
          CASO[caso],
          codigo(t.rama),
          contar(con.map((x) => como(x.v.worker))),
          seg(mediana(con.map((x) => x.v.worker?.tardo))),
          `${con.filter(llegaron).length} de ${con.length}`,
          con.reduce((n, x) => n + x.v.servidor.filter((p) => !p.retenida).length, 0),
          `${delServidor.length} de ${con.length}`,
          delServidor.length ? `${seg(mediana(delServidor))} (${seg(Math.min(...delServidor))} – ${seg(Math.max(...delServidor))})` : '—',
          porColgadas.join(' · '),
          `[corrida](${t.enlace})`,
        ],
      };
    });
  });
  filas.sort((a, b) => orden.indexOf(a.caso) - orden.indexOf(b.caso) || String(a.rama).localeCompare(String(b.rama)));
  return tabla(
    ['Caso', 'Código', 'La petición del menú del worker', 'Cuánto duró desde que salió (mediana)', 'Vueltas en que llegó al servidor alguna petición además de la retenida', 'Esas peticiones, en total', 'Vueltas en que la página recibió un menú del servidor', 'De volver la red a ese menú: mediana (mín – máx)', 'Por número de otras peticiones colgadas: en cuántas llegó alguna', ''],
    filas.map((f) => f.celdas),
  );
}

function controles() {
  return tabla(
    ['Trabajo', 'Android · Chrome', 'Controles que salieron', 'Los que no', 'Vueltas que no valieron', 'Código'],
    mirados.map((t) => [
      `[${t.id}](${t.enlace})${t.parte === 2 ? ' (parte 2)' : ''}`,
      t.equipo.android ? `${t.equipo.android} · ${t.equipo.chrome}` : '—',
      `${t.controles.filter((c) => c.bien).length} de ${t.controles.length}`,
      t.controles.filter((c) => !c.bien).map((c) => c.nombre).join('; ') || '—',
      t.invalidas.length ? contar(t.invalidas.map((i) => `${i.caso} ${i.forma}: ${i.por}`.replaceAll('|', '/'))) : '—',
      `\`${t.sha}\``,
    ]),
  );
}

const bloques = {
  reglas: reglas(),
  seis: seis(),
  despuesdeonline: despuesDeOnline(),
  testigos: testigos(),
  causas: causas(),
  calladaespera: calladaEspera(),
  calladacopia: calladaConCopia(),
  resumen: resumen(),
  controles: controles(),
  parte1: peticion(grupos(1)),
  parte1vistos: vistos(grupos(1)),
  parte2: persona(grupos(2)),
  lentas: lentas(),
  orden: orden_del_fallo(),
  tercero: tercero(),
};
// La sección de T-4.123: las mismas tablas, sólo con sus trabajos.
mirados = trabajos.filter(esDelArreglo);
/** Sin cambiar de red, el menú llega a los 3 s de demora puesta: lo que pase de aquí, desde que vuelve la red, se enseña aparte. */
const MAS_QUE_LA_DEMORA_MS = 3500;
Object.assign(bloques, {
  'arreglo-persona': persona(grupos(2)),
  'arreglo-tercero': tercero(),
  'arreglo-copia': copiaArreglada(),
  'arreglo-orden': orden_del_fallo(),
  'arreglo-lentas': lentas(MAS_QUE_LA_DEMORA_MS),
  'arreglo-controles': controles(),
});

let texto = readFileSync(informe, 'utf8');
for (const [nombre, contenido] of Object.entries(bloques)) {
  const marca = new RegExp(`(<!-- tabla:${nombre} -->)[\\s\\S]*?(<!-- /tabla:${nombre} -->)`);
  if (!marca.test(texto)) throw new Error(`El informe no tiene el bloque ${nombre}.`);
  texto = texto.replace(marca, (_, abre, cierra) => `${abre}\n${contenido}\n${cierra}`);
}
writeFileSync(informe, texto);
console.log(`${trabajos.length} trabajos, ${trabajos.reduce((n, t) => n + t.vueltas.length, 0)} vueltas.`);
