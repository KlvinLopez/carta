#!/usr/bin/env node
/**
 * El iPhone como aparato del personal (T-4.100; P1 parte D): el enlace en Safari, el ícono en la pantalla de inicio, qué
 * pasa al abrir Carta desde ahí (si entra directo o pide otro código), la baja con la sesión abierta y «Usar este teléfono»
 * desde el panel en el mismo iPhone. Lo que iOS decide (si el ícono comparte la sesión de Safari) se anota, no se supone.
 *
 * `PASOS=mesa` sólo mira el ícono que se pone desde una mesa en la primera visita, con Safari limpio: en la vuelta entera
 * la carta ya está instalada cuando se llega a la mesa (T-4.159).
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, esperarA, levantar, SALIDA, secreto } from './entorno.mjs';
import { entrarAlPanel } from './duena.mjs';
import { medida, signo } from './resultados.mjs';
import { abrirTelefono, EN_IPHONE, pasosDe } from './telefono.mjs';
import { Vigia } from './vigia.mjs';

const { frente, servidor, duena, apagar } = await levantar({ duena: true });
let telefono;
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);
const resultados = [];
const anotar = (c) => {
  resultados.push(c);
  decir(`  ${signo(c)} ${c.nombre}${c.detalle ? `: ${c.detalle}` : ''}`);
};
const comprobar = (nombre, bien, detalle = '') => anotar({ nombre, bien, detalle });
let n = 0;
const ver = async (nombre) => {
  await foto(nombre);
  if (EN_IPHONE) writeFileSync(join(SALIDA, `arbol-${String((n += 1)).padStart(2, '0')}-${nombre}.xml`), comun.limpio(await telefono.fuente().catch((e) => e.message)));
};
const NOMBRES = { boton: 'Entrar como Marisol' };
const STAFF = `/staff/${comun.SLUG}`;
/** El acceso del personal en la pantalla de inicio: el nombre con que quedó es el que se toca después. */
let acceso = null;
const loGuardado = (a) => (a ? `«${a.nombre}», abre «${a.ruta.replace(comun.SLUG, '<slug>')}», ${a.sinBarra ? 'sin' : 'con'} barra de Safari` : 'no apareció ningún ícono');
const CODIGO = 'Código QR de ';
/** El código que se ve. Desde el ícono la app es otra ventana de iOS: ahí se lee lo que la pantalla le dice a VoiceOver. */
const pide = async () => {
  const enLaPagina = await telefono.mirar(() => document.querySelector('[aria-label^="Código QR de "]')?.getAttribute('aria-label') ?? '').catch(() => '');
  const texto = enLaPagina || (EN_IPHONE ? await telefono.fuente().catch(() => '') : '');
  return /Código QR de ([2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4})/.exec(texto)?.[1] ?? null;
};
/** Un cronómetro para «la pantalla dice X»: dentro de la página si se puede; si no, preguntándole a la pantalla. */
async function cronometro() {
  const vigia = await new Vigia(telefono).mirar().catch(() => null);
  return async (texto, seVe, desde) => {
    // Se espera de más: el reloj es el de la página, y una máquina ahogada tarda en contestar, no en pintar.
    if (vigia) return vigia.tardo(texto, desde, { plazo: 60_000 });
    return (await esperarA(seVe, { plazo: 60_000 })) ? Date.now() - desde : null;
  };
}
async function aprobar(nombre) {
  let codigo = null;
  await esperarA(async () => Boolean((codigo = await pide())), { plazo: 60_000 });
  if (!codigo) throw new Error('No enseña ningún código.');
  const tardo = await cronometro();
  const aparato = await servidor.aprobarAparato(secreto(codigo, 'codigo-de-aparato'), nombre);
  return { aparato, tardo: await tardo('Entrar como Marisol', () => telefono.hay(NOMBRES), Date.now()) };
}
async function entrarConPin() {
  await telefono.tocar(NOMBRES);
  for (const d of comun.PIN_DESARROLLO) await telefono.tocar({ boton: d });
  await telefono.tocar({ boton: 'Entrar' });
  await telefono.buscar({ empieza: 'Mesa 1, ' });
}

/** Desde una mesa, el ícono es el de quien come: con otro nombre u otra dirección sería el del personal o la página suelta. */
async function desdeUnaMesa(nombre) {
  await telefono.abrir(`${frente.carta}/m/${servidor.mesas()[0].codigo}`);
  // En el árbol de lo que se ve, que es Safari: hasta que la carta de la mesa no está delante, no se agrega nada.
  await telefono.buscar({ boton: 'Filtros' }, { plazo: 60_000 });
  await esperar(2000);
  if (!EN_IPHONE) return;
  const carta = await paso('desde una mesa, Agregar a Inicio', () => telefono.ponerEnInicioYLeer(ver));
  comprobar(nombre, carta?.nombre === 'Carta' && carta.ruta === '/', loGuardado(carta));
}

async function todo() {
  await paso('el enlace «Entrada del personal» enseña un código', async () => {
    await telefono.abrir(`${frente.carta}${STAFF}`);
    if (!(await esperarA(async () => Boolean(await pide()), { plazo: 60_000 }))) throw new Error('No enseña ningún código.');
    await telefono.cerrarConsejo?.();
  });
  comprobar('sin autorizar se ve un código con su QR y ningún nombre', !(await telefono.hay(NOMBRES)));
  // La dirección va en la línea: con la app de un ícono abierta de fondo, esto puede leer su ventana y no la de Safari.
  const puesto = await telefono.mirar(() => `en ${location.pathname}: manifiesto ${document.querySelector('link[rel="manifest"]')?.getAttribute('href')}, nombre «${document.querySelector('meta[name="apple-mobile-web-app-title"]')?.getAttribute('content')}»`);
  decir(`  ▪ la página, antes de «Agregar a Inicio», enlaza: ${puesto}`);
  if (EN_IPHONE) {
    acceso = await paso('Compartir → Agregar a Inicio → Agregar', () => telefono.ponerEnInicioYLeer(ver));
    // AC-45.36: con otro nombre u otra dirección es el ícono de la carta, y ahí no llegan los avisos.
    comprobar('el ícono guarda la app del personal', acceso?.nombre === 'Personal' && acceso.ruta === STAFF && acceso.sinBarra, loGuardado(acceso));
    await telefono.volverASafari();
  }

  const enSafari = await paso('aprobarlo pasa solo a los nombres', () => aprobar('iPhone de prueba'));
  comprobar('en 10 segundos o menos', enSafari.tardo !== null && enSafari.tardo <= 10_000, `${enSafari.tardo} ms`);
  if (EN_IPHONE) {
    const abierto = await paso('abrirlo desde el ícono', () => telefono.abrirIcono(acceso.nombre, ver));
    await esperar(4000);
    await ver('desde-el-icono');
    const que = !abierto ? 'no se abrió' : (await telefono.hay(NOMBRES)) ? 'entra directo a los nombres' : (await pide()) ? 'pide otro código' : `otra cosa: ${(await telefono.mirar(() => document.body.innerText).catch((e) => e.message)).replace(/\s+/g, ' ').slice(0, 160)}`;
    decir(`  ▪ desde el ícono, ${que}`);
    // Sin abrirlo no se sabe qué hace Carta: no es un fallo suyo.
    if (abierto) comprobar('el ícono abre la entrada del personal', !que.startsWith('otra'), que);
    else anotar(medida('el ícono abre la entrada del personal', false, false, 'el ícono no se abrió, ni al segundo intento'));
    if (que === 'pide otro código') await paso('aprobar también el del ícono', () => aprobar('iPhone de prueba, el ícono'));
    // Lo que sigue va en Safari: dentro de la app del ícono los botones de la página no se encuentran.
    await telefono.volverASafari();
    await telefono.abrir(`${frente.carta}${STAFF}`);
  }
  await paso('entrar con el PIN', entrarConPin);
  await foto('dentro');

  const tardo = await cronometro();
  const activos = servidor.sql(`select string_agg(id::text, ' ') from aparato_personal where activo`).split(' ');
  const rid = servidor.sql(`select id from restaurante where slug = '${comun.SLUG}'`);
  const en = Date.now();
  for (const id of activos) {
    const { estado } = await duena('POST', `/restaurantes/${rid}/aparatos/${id}/baja`);
    if (estado !== 204) throw new Error(`La baja del aparato respondió HTTP ${estado}`);
  }
  const fuera = await tardo(CODIGO, async () => Boolean(await pide()), en);
  comprobar('dado de baja con la sesión abierta, vuelve solo a la pantalla del código', fuera !== null, `${fuera} ms`);
  await foto('dado-de-baja');

  await paso('el panel en el mismo teléfono', () => entrarAlPanel(telefono, frente));
  await paso('Personal → Usar este teléfono → Sí, usarlo', async () => {
    await telefono.abrir(`${frente.panel}/admin/personal`);
    await telefono.tocar({ boton: 'Usar este teléfono' }, { plazo: 40_000 });
    await telefono.buscar({ boton: 'Sí, usarlo' }, { plazo: 40_000 });
    await esperar(1500); // el botón no contesta a un toque pegado a su aparición
    await foto('usar-este-telefono');
    await telefono.tocar({ boton: 'Sí, usarlo' });
    await telefono.buscar(NOMBRES, { plazo: 30_000 });
  });
  comprobar('«Usar este teléfono» lleva a los nombres sin escribir ningún código', servidor.sql('select count(*) from aparato_personal where activo') === '1');
  await foto('sin-codigo');
  if (EN_IPHONE) {
    const otraVez = await paso('abrir otra vez el ícono', () => telefono.abrirIcono(acceso.nombre, ver));
    await esperar(4000);
    const que = !otraVez ? 'no se abrió' : (await telefono.hay(NOMBRES)) ? 'entra directo a los nombres' : (await pide()) ? 'pide su propio código' : 'otra cosa';
    // La app del ícono seguía abierta: si enseña los nombres puede ser lo que ya tenía en pantalla, no la sesión de Safari.
    decir(`  ▪ tras «Usar este teléfono» en Safari, el ícono ${que}${que === 'entra directo a los nombres' ? ' (su app seguía abierta de antes)' : ''}`);
    await ver('icono-despues');
    // En la segunda visita la app ya está instalada en Safari (su worker) y la página puede salir de su copia.
    await telefono.volverASafari();
    await telefono.abrir(`${frente.carta}${STAFF}`);
    await telefono.buscar(NOMBRES, { plazo: 60_000 });
    await esperar(2000);
    // Que el worker lleve la página, no sólo que se haya pedido: con la app de un ícono de fondo, `mirar` puede leer la suya.
    let pagina;
    const conWorker = await esperarA(async () => (pagina = await telefono.mirar(() => ({ ruta: location.pathname, controlada: Boolean(navigator.serviceWorker?.controller) }))).ruta.startsWith('/staff/') && pagina.controlada, { plazo: 20_000 });
    const segunda = await paso('segunda visita, Agregar a Inicio', () => telefono.ponerEnInicioYLeer(ver));
    comprobar('en la segunda visita, con el worker, el ícono guarda la app del personal', Boolean(conWorker) && segunda?.nombre === 'Personal' && segunda.ruta === STAFF && segunda.sinBarra, `${loGuardado(segunda)}${conWorker ? '' : `; el worker no lleva la página (${pagina ? `en ${pagina.ruta.replace(comun.SLUG, '<slug>')}, ${pagina.controlada ? 'con' : 'sin'} worker` : 'no se leyó'})`}`);
    // Lo que no puede romperse al arreglar lo del personal.
    await telefono.volverASafari();
    await desdeUnaMesa('desde una mesa, el ícono es el de la carta');
  }
}

try {
  if (process.env.PASOS && process.env.PASOS !== 'mesa') throw new Error(`Pasos que este guion no tiene: ${process.env.PASOS}. Los que hay: mesa.`);
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));
  if (process.env.PASOS === 'mesa') await desdeUnaMesa('en la primera visita, desde una mesa, el ícono es el de la carta');
  else await todo();
} catch (error) {
  comprobar('el guion llegó al final', false, error.message);
  decir(error.stack);
  if (telefono) await ver('fallo').catch(() => undefined);
} finally {
  writeFileSync(join(SALIDA, 'iphone-personal.json'), comun.limpio(JSON.stringify({ resultados, pasos }, null, 1)));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}
const mal = resultados.filter((r) => !r.bien);
decir(`\n${resultados.length - mal.length} de ${resultados.length} comprobaciones bien.`);
process.exit(mal.length ? 1 : 0);
