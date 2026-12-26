#!/usr/bin/env node
/**
 * Junta lo que midieron las corridas de «Teléfonos simulados» (T-4.100) para el informe: ninguna cifra va a mano.
 *
 * Uso: `node pruebas/telefonos/juntar.mjs <carpeta de artefactos> <informe.md> <id de corrida>…`. En la carpeta van los
 * artefactos de cada corrida, descomprimidos en `<sha de 8>/<id del trabajo>/`. Los minutos y el enlace de cada trabajo los
 * da GitHub (`gh api`). Escribe los datos en un `.json` junto al informe y rehace en él los bloques entre
 * `<!-- tabla:… -->` y `<!-- /tabla:… -->`.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { TRABAJOS } from './matriz.mjs';
import { cayoLoRoto, comprobaciones, resultadosDe } from './resultados.mjs';

const [carpeta, informe, ...corridas] = process.argv.slice(2);
if (!corridas.length) throw new Error('Uso: juntar.mjs <carpeta de artefactos> <informe.md> <id de corrida>…');
const REPO = 'repos/klvinlopez/carta';
const gh = (ruta) => JSON.parse(execFileSync('gh', ['api', ruta], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
const NOMBRE = { ios: 'iPhone', android: 'Android' };

const trabajos = [];
for (const corrida of corridas) {
  const { head_sha: sha } = gh(`${REPO}/actions/runs/${corrida}`);
  const { jobs } = gh(`${REPO}/actions/runs/${corrida}/jobs?per_page=100`);
  for (const job of jobs) {
    const id = Object.keys(TRABAJOS).find((t) => job.name === `${NOMBRE[t.split('-')[0]]} · ${TRABAJOS[t].que}`);
    if (!id || job.status !== 'completed') continue;
    const datos = resultadosDe(join(carpeta, sha.slice(0, 8), id));
    trabajos.push({
      id,
      que: job.name,
      control: Boolean(TRABAJOS[id].roto),
      sha: sha.slice(0, 8),
      enlace: job.html_url,
      minutos: Math.round((Date.parse(job.completed_at) - Date.parse(job.started_at)) / 6000) / 10,
      guion_s: Math.round(((s) => (s ? (Date.parse(s.completed_at) - Date.parse(s.started_at)) / 1000 : 0))(job.steps?.find((p) => p.name === 'El guion'))),
      comprobaciones: comprobaciones(datos),
    });
  }
}
writeFileSync(informe.replace(/\.md$/, '.json'), `${JSON.stringify(trabajos, null, 1)}\n`);

const celda = (t) => String(t).replaceAll('|', '\\|').replaceAll('\n', ' ');
/** La última corrida de cada trabajo que llegó a comprobar algo; de un control, la última en que cayó lo que se rompió. */
const ultimas = Object.keys(TRABAJOS)
  .map((id) => trabajos.filter((t) => t.id === id && (t.control ? cayoLoRoto(t.comprobaciones, TRABAJOS[id].cae).length : t.comprobaciones.some((c) => c.nombre !== 'el guion llegó al final'))).at(-1))
  .filter(Boolean);
/** Una vuelta: lo que corre sin pedir nada por su nombre. */
const vuelta = ultimas.filter((t) => !TRABAJOS[t.id].aparte);
const suma = (sistema) => vuelta.filter((t) => t.id.startsWith(sistema)).reduce((s, t) => s + t.minutos, 0);
const entero = (n) => n.toFixed(0);
/** Dólares por minuto de cada máquina (docs.github.com, «Actions runner pricing», 26 de diciembre de 2026). Redondea hacia arriba cada trabajo. */
const PRECIO = { ios: 0.062, android: 0.006 };
const costo = vuelta.reduce((s, t) => s + Math.ceil(t.minutos) * PRECIO[t.id.split('-')[0]], 0);
const tablas = {
  medido: [
    '| Prueba | Qué comprobó | ¿Bien? | Lo que midió |',
    '|---|---|---|---|',
    ...ultimas
      .filter((t) => !t.control)
      .flatMap((t) => t.comprobaciones.map((c, i) => `| ${i ? '' : `[${celda(t.que)}](${t.enlace})`} | ${celda(c.nombre)} | ${c.bien === null ? 'No probado' : c.bien ? 'Sí' : '**No**'} | ${celda(c.detalle || '—')} |`)),
  ],
  controles: [
    '| Control | Qué salió en rojo |',
    '|---|---|',
    ...ultimas
      .filter((t) => t.control)
      .map((t) => `| [${celda(t.que)}](${t.enlace}) | ${t.comprobaciones.filter((c) => c.bien === false && c.nombre !== 'el guion llegó al final').map((c) => celda(`${c.nombre}: ${c.detalle || 'no'}`)).join('<br>')} |`),
  ],
  minutos: [
    '| Prueba | Minutos del trabajo entero | De ellos, el guion | Corridas |',
    '|---|---|---|---|',
    ...ultimas.map((t) => `| ${celda(t.que)}${TRABAJOS[t.id].aparte ? ' (aparte)' : ''} | ${t.minutos.toFixed(1)} | ${(t.guion_s / 60).toFixed(1)} | ${trabajos.filter((x) => x.id === t.id).length} |`),
    `| **Una vuelta de todo** | **${entero(suma('ios') + suma('android'))}** (${entero(suma('ios'))} de Mac y ${entero(suma('android'))} de Linux) | | |`,
    '',
    `Con el repositorio privado, una vuelta costaría ${costo.toFixed(2)} dólares. Con cinco Macs a la vez, los iPhones de una vuelta tardan cerca de ${entero(suma('ios') / 5)} minutos; los Android van al mismo tiempo. Lo que dice «aparte» sólo corre si se pide por su nombre.`,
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
