#!/usr/bin/env node
/**
 * El teclado sobre las seis cifras (T-4.100, para T-4.104). Quien escaneó toca «Unirme a la mesa» y el teclado sale solo:
 * ¿se ven las cifras que escribe y «Entrar a la mesa», y el botón contesta al primer toque sin guardar el teclado?
 *
 * Lo que la página cree (`visualViewport`) se compara con lo que de verdad tapa la pantalla: el teclado y, en Safari, la
 * barra de la palomita y la cápsula con la dirección, que flotan encima. En una mesa distinta cada vez, con cifras
 * equivocadas a propósito: cuenta que el servidor reciba el toque, y así nadie se sienta.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, esperarA, levantar, SALIDA } from './entorno.mjs';
import { abrirTelefono, EN_IPHONE, escanear, pasosDe, tocarUnirme } from './telefono.mjs';

const VUELTAS = Number(process.env.VUELTAS ?? '5');
const CAMPO = { campo: 'seis cifras' };
const ENTRAR = { boton: 'Entrar a la mesa' };
const { frente, servidor, apagar } = await levantar();
let telefono;
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);
const resultados = [];
const comprobar = (nombre, bien, detalle = '') => {
  resultados.push({ nombre, bien, detalle });
  decir(`  ${bien ? '✓' : '✗'} ${nombre}${detalle ? `: ${detalle}` : ''}`);
};
const loQueCreeLaPagina = () => {
  const campo = document.querySelector('input[aria-label^="Las seis cifras"]');
  const boton = [...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Entrar a la mesa').at(-1);
  const caja = (e) => {
    const r = e?.getBoundingClientRect();
    return r ? { arriba: r.top, abajo: r.bottom } : null;
  };
  const v = window.visualViewport;
  return {
    innerHeight,
    visualViewport: { height: v.height, offsetTop: v.offsetTop, pageTop: v.pageTop, scale: v.scale },
    scrollY,
    campo: caja(campo),
    cifras: caja(campo?.parentElement),
    boton: caja(boton),
    hoja: caja(campo?.closest('[role="dialog"]')),
  };
};
const redondo = (o) => JSON.parse(JSON.stringify(o), (_, x) => (typeof x === 'number' ? Math.round(x * 10) / 10 : x));
async function medir() {
  const pagina = await telefono.mirar(loQueCreeLaPagina);
  const tapa = await telefono.loQueTapa();
  const a = await telefono.aPantalla(CAMPO, pagina.campo.arriba);
  const desde = Math.min(...Object.values(tapa).filter((y) => y !== null), Infinity);
  const v = pagina.visualViewport;
  const pantalla = { cifras: [a(pagina.cifras.arriba), a(pagina.cifras.abajo)], boton: [a(pagina.boton.arriba), a(pagina.boton.abajo)], hastaDondeCreeLaPagina: a(v.offsetTop + v.height) };
  return { pagina: redondo(pagina), tapa, pantalla, loPrimeroQueTapa: Number.isFinite(desde) ? desde : null };
}
const seVe = ([, abajo], tope) => tope === null || abajo <= tope;

const vueltas = [];
try {
  const mesero = await comun.PersonalDeGuion.entrar(servidor);
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));
  for (const [i, mesa] of servidor.mesas().slice(0, VUELTAS).entries()) {
    decir(`▶ Mesa ${mesa.numero}`);
    const { cifras } = await mesero.darEntrada(mesa.numero);
    const otras = `${(Number(cifras[0]) + 1) % 10}${cifras.slice(1)}`;
    const intentos = () => frente.peticiones.filter((p) => p.metodo === 'POST' && p.ruta.endsWith('/sesion/entrar')).length;
    await paso('escanear', () => escanear(telefono, `${frente.carta}/m/${mesa.codigo}`, mesa.numero));
    const toques = await tocarUnirme(telefono, { boton: `Unirme a la mesa ${mesa.numero}` });
    const solo = await esperarA(() => telefono.tecladoALaVista(), { plazo: 10_000 });
    if (!solo) {
      await telefono.tocar(CAMPO);
      await esperarA(() => telefono.tecladoALaVista(), { plazo: 5000 });
    }
    await esperar(1500); // el teclado termina de subir y la hoja, de acomodarse
    const antes = await medir();
    await foto(`mesa${mesa.numero}-teclado`);
    await paso('escribir las seis cifras', () => telefono.teclear(otras));
    const escritas = await medir();
    await foto(`mesa${mesa.numero}-escritas`);
    // Si el centro del botón está libre se toca una sola vez, ahí. Si no, se prueba a subirlo deslizando, con el teclado abierto.
    const tope = escritas.loPrimeroQueTapa;
    const libre = tope === null || (escritas.pantalla.boton[0] + escritas.pantalla.boton[1]) / 2 < tope - 2;
    const previos = intentos();
    const deslices = await telefono.tocar(ENTRAR, { plazo: 8000 }).catch(() => null);
    const contesto = deslices !== null && (await esperarA(() => intentos() > previos, { plazo: 5000 }));
    await esperar(1200);
    await foto(`mesa${mesa.numero}-tras-el-toque`);
    const vuelta = { mesa: mesa.numero, toques, solo, antes, escritas, libre, deslices, contesto, tecladoDespues: await telefono.tecladoALaVista() };
    vueltas.push(vuelta);
    if (i === 0) decir(JSON.stringify(vuelta.escritas, null, 1));
    const p = escritas.pantalla;
    decir(`    cifras ${p.cifras.join('–')} · botón ${p.boton.join('–')} · lo primero que tapa empieza en ${tope} (${JSON.stringify(escritas.tapa)}) · la página cree que ve hasta ${p.hastaDondeCreeLaPagina}`);
    decir(`    «Entrar a la mesa»: ${deslices === null ? 'no hubo forma de alcanzarlo con el teclado abierto' : `se tocó tras ${deslices} deslices y ${contesto ? 'contestó' : 'NO contestó'}`}`);
  }
  const cuantas = (f) => vueltas.filter(f).length;
  const de = (f) => [cuantas(f) === VUELTAS, `${cuantas(f)} de ${VUELTAS}`];
  comprobar('«Unirme a la mesa» abre la hoja al primer toque', ...de((v) => v.toques.length === 1));
  comprobar('con el teclado abierto se ven enteras las seis cifras', ...de((v) => seVe(v.escritas.pantalla.cifras, v.escritas.loPrimeroQueTapa)));
  comprobar('y «Entrar a la mesa»', ...de((v) => seVe(v.escritas.pantalla.boton, v.escritas.loPrimeroQueTapa)));
  comprobar('que contesta al primer toque, sin deslizar ni guardar el teclado', ...de((v) => v.deslices === 0 && v.contesto));
} catch (error) {
  comprobar('el guion llegó al final', false, error.message);
  decir(error.stack);
  if (EN_IPHONE) writeFileSync(join(SALIDA, 'fallo.xml'), comun.limpio(await telefono?.fuente().catch(() => '') ?? ''));
  await telefono?.captura(SALIDA, 'fallo').catch(() => undefined);
} finally {
  writeFileSync(join(SALIDA, 'teclado.json'), comun.limpio(JSON.stringify({ telefono: EN_IPHONE ? 'iPhone' : 'Android', resultados, vueltas, pasos }, null, 1)));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}
const mal = resultados.filter((r) => !r.bien);
decir(`\n${resultados.length - mal.length} de ${resultados.length} comprobaciones bien.`);
process.exit(mal.length ? 1 : 0);
