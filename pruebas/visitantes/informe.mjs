#!/usr/bin/env node
/**
 * El informe de un visitante (T-4.68). Todas las cifras salen de la corrida; lo que juzga quien la revisó va aparte, en
 * `juicio.json`, y en el informe queda marcado como suyo.
 *
 *   node pruebas/visitantes/informe.mjs <carpeta de la corrida> <informe.md>
 *
 * Junto al informe, en una carpeta con su mismo nombre, quedan `corrida.json`, `juicio.json` (se escribe ahí antes de
 * generar) y **sólo las capturas que el informe enseña**. Sin `<carpeta de la corrida>` (`-`), regenera con lo guardado.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const GRAVEDAD = ['alta', 'media', 'baja'];
const LOGRADO = { si: 'Sí', a_medias: 'A medias', no: 'No' };

const miles = (n) => Number(n).toLocaleString('en-US');
const usd = (n) => `${n.toFixed(2)} USD`;
const minutos = (s) => `${Math.floor(s / 60)} min ${s % 60} s`;
const cita = (t) => String(t).split('\n').map((l) => `> ${l}`).join('\n');

/** La captura que enseña una sospecha: la de su duda, o la del paso que se nombra. */
function capturaDe(corrida, sospecha) {
  if (sospecha.duda) return corrida.dudas.find((d) => d.numero === sospecha.duda)?.captura;
  return corrida.registro.find((r) => r.paso === sospecha.paso)?.captura;
}

export function redactar(corrida, juicio, { carpeta, pesos }) {
  const { consumo, mundo, fin } = corrida;
  const sinUsar = corrida.dudas.filter((d) => !juicio.sospechas.some((s) => s.duda === d.numero));
  if (sinUsar.length) throw new Error(`Faltan en el juicio las dudas ${sinUsar.map((d) => d.numero).join(', ')}.`);
  for (const s of juicio.sospechas) {
    if (!GRAVEDAD.includes(s.gravedad)) throw new Error(`Gravedad desconocida: ${s.gravedad}`);
    if (s.duda && !corrida.dudas.some((d) => d.numero === s.duda)) throw new Error(`No hay duda ${s.duda}.`);
  }
  const ordenadas = [...juicio.sospechas].sort((a, b) => GRAVEDAD.indexOf(a.gravedad) - GRAVEDAD.indexOf(b.gravedad));
  const imagen = (nombre, texto) => (nombre ? `<img src="${carpeta}/${nombre}" alt="${texto}" width="260">` : '*(sin captura)*');

  const l = [];
  l.push(`# Visitante sin guion: ${juicio.titulo} (T-4.68)`, '');
  l.push(`> Lo genera \`pruebas/visitantes/informe.mjs\` con \`${carpeta}/corrida.json\` (la corrida) y \`${carpeta}/juicio.json\` (lo que juzga quien la revisó). Son **sospechas**, no fallos: cada una se repite a mano antes de anotarla.`, '');
  l.push('## En corto', '');
  l.push(`- **Qué quería (sus palabras):** ${fin ? fin.queria : '*no usó «terminar»*'}`);
  l.push(`- **Si lo logró (según él):** ${fin ? `${LOGRADO[fin.logrado] ?? fin.logrado}. ${fin.resumen}` : '*no lo dijo*'}`);
  l.push(`- **Lo que quedó en la base (no es su palabra):** comensales que entraron, ${mundo.entraron ?? mundo.entro}; comandas: ${mundo.comandas.join(', ') || 'ninguna'}; llamadas: ${mundo.llamadas?.join(', ') || 'ninguna'}; pagos validados, ${mundo.pagosValidados}; mesa ${mundo.mesaLibre ? 'liberada' : '**sin liberar**'}.`);
  l.push(`- **Acciones:** ${corrida.pasos} de ${corrida.tope}; dudas que anotó: ${corrida.dudas.length}; duró ${minutos(corrida.segundos)}.`);
  l.push(`- **Consumo del visitante:** ${consumo.usd === null ? 'sin costo estimado' : `${usd(consumo.usd)} (estimación del CLI, no una factura)`}.`, '');

  l.push('## Sospechas, de la más grave a la menos', '');
  l.push('La gravedad es juicio mío. «Vio» sale del registro; «Supongo» es mi lectura y puede estar mal.', '');
  ordenadas.forEach((s, i) => {
    const duda = s.duda ? corrida.dudas.find((d) => d.numero === s.duda) : null;
    const paso = duda?.paso ?? s.paso;
    const pantalla = duda?.pantalla ?? corrida.registro.find((r) => r.paso === paso)?.queda ?? '';
    l.push(`### ${i + 1}. ${s.titulo} · gravedad ${s.gravedad}`, '');
    l.push(`**Dónde:** acción ${paso}, pantalla ${pantalla}.`, '');
    l.push(duda ? `**Vio y anotó (sus palabras):**\n\n${cita(duda.texto)}` : `**Vio (él no lo anotó como duda):** ${s.vio}`, '');
    l.push(`**Supongo:** ${s.supongo}`, '');
    l.push(`**Para repetirlo:** ${s.repetir}`, '');
    l.push(imagen(capturaDe(corrida, s), s.titulo), '');
  });

  if (juicio.observaciones?.length) {
    l.push('## Otras cosas del registro', '');
    juicio.observaciones.forEach((o) => l.push(`- ${o}`));
    l.push('');
  }
  if (fin) l.push('## Cómo terminó', '', imagen(fin.captura, 'pantalla final'), '');

  l.push('## Consumo', '');
  l.push('| Dato | Valor |', '|---|---|');
  l.push(`| Modelo y esfuerzo | \`${corrida.modelo}\`, ${corrida.esfuerzo} |`);
  l.push(`| Tokens de entrada | ${miles(consumo.entrada)} |`);
  l.push(`| Tokens de salida | ${miles(consumo.salida)} |`);
  l.push(`| Tokens de caché leídos | ${miles(consumo.cacheLeida)} |`);
  l.push(`| Tokens de caché escritos | ${miles(consumo.cacheEscrita)} |`);
  l.push(`| Costo estimado por el CLI | ${consumo.usd === null ? '—' : usd(consumo.usd)} |`);
  l.push(`| Primera petición | ${miles(corrida.primeraPeticion)} tokens |`);
  l.push(`| Peticiones revisadas / con algo de fuera | ${corrida.revision.peticiones} / ${corrida.revision.ajeno.length} |`);
  l.push(`| Tiempo del visitante / con montar y desmontar | ${minutos(corrida.segundos)} / ${minutos(corrida.segundosEnTotal)} |`);
  l.push(`| Peso de las capturas guardadas aquí | ${miles(Math.round(pesos.guardadas / 1024))} KB (${pesos.cuantas}) |`, '');

  if (consumo.usd !== null) {
    const porAccion = consumo.usd / corrida.pasos;
    l.push('## Lo que costarían los otros cuatro (supuesto)', '');
    l.push(`No se han corrido. **Supongo** que cada uno cuesta como éste: entre lo mismo (${usd(consumo.usd)}) y lo que daría llegar al tope de ${corrida.tope} acciones a ${porAccion.toFixed(3)} USD por acción (${usd(porAccion * corrida.tope)}). Los cuatro juntos: **de ${usd(4 * consumo.usd)} a ${usd(4 * porAccion * corrida.tope)}**. La cuenta se queda corta si la caché rinde menos, porque cada acción carga las pantallas anteriores y las corridas largas pesan más por acción. **Dato por conseguir:** correrlos (una vez cada uno).`, '');
  }
  if (juicio.construccion) {
    const c = juicio.construccion;
    l.push('## Lo que gastó construir la herramienta', '');
    l.push(`Aparte del visitante. ${c.como}`, '');
    l.push('| Tokens | Valor |', '|---|---|');
    l.push(`| Entrada | ${miles(c.entrada)} |`, `| Salida | ${miles(c.salida)} |`, `| Caché leídos | ${miles(c.cacheLeida)} |`, `| Caché escritos | ${miles(c.cacheEscrita)} |`, '');
  }
  l.push('## Límites de esta corrida', '');
  juicio.limites.forEach((t) => l.push(`- ${t}`));
  l.push('');
  return l.join('\n');
}

function main([origen, destino]) {
  if (!origen || !destino) throw new Error('Uso: informe.mjs <carpeta de la corrida | -> <informe.md>');
  const informe = resolve(destino);
  const carpeta = informe.replace(/\.md$/, '');
  mkdirSync(carpeta, { recursive: true });
  if (origen !== '-') copyFileSync(join(origen, 'corrida.json'), join(carpeta, 'corrida.json'));
  const corrida = JSON.parse(readFileSync(join(carpeta, 'corrida.json'), 'utf8'));
  const juicio = JSON.parse(readFileSync(join(carpeta, 'juicio.json'), 'utf8'));

  const usadas = [...new Set([...juicio.sospechas.map((s) => capturaDe(corrida, s)), corrida.fin?.captura].filter(Boolean))];
  let guardadas = 0;
  for (const nombre of usadas) {
    const aqui = join(carpeta, nombre);
    if (origen !== '-') copyFileSync(join(origen, nombre), aqui);
    if (!existsSync(aqui)) throw new Error(`Falta la captura ${nombre}.`);
    guardadas += statSync(aqui).size;
  }
  writeFileSync(informe, redactar(corrida, juicio, { carpeta: basename(carpeta), pesos: { guardadas, cuantas: usadas.length } }));
  console.log(`${informe}: ${juicio.sospechas.length} sospechas, ${usadas.length} capturas, ${Math.round(guardadas / 1024)} KB`);
}

main(process.argv.slice(2));
