#!/usr/bin/env node
/**
 * Quien se unió con el QR del mesero sigue en su mesa al recargar la página (T-4.139; AC-01.4 y AC-34.1). Tres formas de
 * volver a cargarla: recargar, cargar `/m/mesa` de nuevo (como en otra pestaña: nada en memoria) y «Seguir en la mesa N»
 * tras escanear otra. Después, quien sale y entra con las seis cifras hace las dos primeras: la mirada sabe decir que sí.
 * Al final, otra vez con el QR, `/m/mesa` en una pestaña nueva, que además dice el nombre del restaurante.
 *
 * Sin red (T-4.145): quien entró con las seis cifras recarga su mesa y sigue viendo la carta, con el nombre del
 * restaurante. Con el QR del mesero se apunta sin juzgar. La red se corta en el frente en los dos; en Android además va
 * el modo avión (el iPhone simulado no tiene).
 *
 * No lleva `ROTO`: el 30 de diciembre de 2026 las comprobaciones del QR salían en rojo contra Carta tal cual, y ése es su
 * control hasta que llegue el arreglo.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, esperarA, levantar, SALIDA } from './entorno.mjs';
import { abrirTelefono, EN_IPHONE, escanear, pasosDe, tocarHasta, unirse, unirseConElQr } from './telefono.mjs';

const { frente, servidor, apagar } = await levantar({});
let telefono;
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);
const resultados = [];
const vistas = {};
const comprobar = (nombre, bien, detalle = '') => {
  resultados.push({ nombre, bien, detalle });
  decir(`  ${bien ? '✓' : '✗'} ${nombre}${detalle ? `: ${detalle}` : ''}`);
};

/**
 * Lo que enseña la página: a qué mesa dice que pertenece, si a alguna. Quien está en una ve su bienvenida («Estás en la mesa
 * N») o el menú con «Mi mesa» y el número arriba.
 */
const loQueVe = () =>
  telefono.mirar(() => {
    const titulo = document.querySelector('h1')?.textContent.trim().slice(0, 60) ?? null;
    const enElMenu = [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Mi mesa');
    const numero = /^Estás en la mesa (\d+)$/.exec(titulo ?? '')?.[1] ?? (enElMenu ? /Mesa\s*(\d+)/.exec(document.querySelector('header')?.textContent ?? document.body.textContent)?.[1] : null);
    return {
      ruta: location.pathname.replace(/^\/m\/(?!mesa|llave)[^/]+/, '/m/<codigo>'),
      mesa: numero ? Number(numero) : null,
      titulo,
      vencio: /Tu (?:lugar en la mesa|sesión) venció/.test(titulo ?? ''),
    };
  });
/** Espera a que la página diga algo, una mesa o que venció, y lo apunta con su foto. */
async function mirarLo(nombre) {
  await esperarA(async () => {
    const v = await loQueVe().catch(() => null);
    return Boolean(v && (v.mesa || v.vencio));
  }, { plazo: 30_000 });
  await esperar(3000); // que no sea una pantalla de paso
  vistas[nombre] = await loQueVe();
  await foto(nombre);
  decir(`    ${nombre}: ${JSON.stringify(vistas[nombre])}`);
  return vistas[nombre];
}
/** Con `ruta`, otra dirección en la misma pestaña: en el iPhone, abrirla por fuera dejaba a la vista una y leía la otra. */
async function recargar(ruta = null) {
  await telefono.mirar((a) => {
    window.__antes = true;
    if (a) location.assign(a);
    else location.reload();
  }, ruta);
  if (!(await esperarA(() => telefono.mirar(() => !window.__antes && document.readyState === 'complete').catch(() => false), { plazo: 30_000 }))) throw new Error('La página no se volvió a cargar.');
}
/** El modo avión sólo lo tiene el emulador; el teléfono llega por `adb reverse`, así que la red se corta aparte. */
async function sinRed(si) {
  frente.estado.cortado = si;
  if (si) frente.cortarLoAbierto();
  if (!EN_IPHONE && telefono.orden && !process.env.ENSAYO) await telefono.orden(`cmd connectivity airplane-mode ${si ? 'enable' : 'disable'}`);
}
/** Por qué el caso del QR no se juzga. */
const NUNCA_ESTUVO = 'Nunca estuvo: igual en e3105f85, sin T-4.145, el 30 de diciembre de 2026';
/** El nombre del restaurante y cuántos precios hay a la vista: con eso se sabe si está la carta. */
const laCarta = () =>
  telefono.mirar(() => ({ nombre: document.body.textContent.includes('La Ceiba'), precios: (document.body.textContent.match(/\$\s?\d/g) ?? []).length }));
/** Con el service worker ya al mando, corta la red, recarga, apunta lo que se ve y la devuelve. */
async function recargarSinRed(nombre) {
  const conWorker = await esperarA(() => telefono.mirar(() => Boolean(navigator.serviceWorker?.controller)), { plazo: 20_000 });
  await esperar(3000);
  await sinRed(true);
  try {
    await paso('recargar sin red', () => recargar());
    await esperarA(async () => (await laCarta().catch(() => null))?.precios > 0, { plazo: 30_000 });
    await esperar(3000);
    const v = { ...(await loQueVe()), ...(await laCarta()), conWorker: Boolean(conWorker), red: await preguntar() };
    vistas[nombre] = v;
    await foto(nombre);
    decir(`    ${nombre}: ${JSON.stringify(v)}`);
    return v;
  } finally {
    await sinRed(false);
    await esperar(3000);
  }
}
/** Que la red sí esté cortada: sin esto, ver la carta no probaría nada. */
async function preguntar() {
  await telefono.mirar(() => {
    window.__red = null;
    fetch('/health', { cache: 'no-store' }).then((r) => (window.__red = r.status), () => (window.__red = 'sin red'));
    return true;
  });
  await esperarA(() => telefono.mirar(() => window.__red !== null), { plazo: 20_000 });
  return telefono.mirar(() => window.__red);
}
const deLaCopia = (v) =>
  `${v.precios > 0 ? `${v.precios} precios a la vista` : `«${v.titulo}», sin precios`} (${v.ruta}); ${v.nombre ? 'dice' : 'no dice'} «La Ceiba»${v.red === 'sin red' ? '' : `; la red NO estaba cortada (/health: ${v.red})`}${v.conWorker ? '' : '; no se puede medir: la app no quedó guardada (sin worker)'}`;
/** «Salir» de la mesa con la cookie de la página: aquí no se prueba el botón. */
async function salir() {
  const salida = await telefono.mirar(() => {
    window.__salio = null;
    fetch('/api/v1/p/mesa/salir', { method: 'POST' }).then((r) => (window.__salio = r.status));
    return true;
  });
  if (!salida || !(await esperarA(() => telefono.mirar(() => window.__salio !== null), { plazo: 30_000 }))) throw new Error('No contestó «salir».');
  const contesto = await telefono.mirar(() => window.__salio);
  if (contesto !== 204) throw new Error(`«Salir» contestó ${contesto}.`);
}
const dice = (v) => (v.mesa ? `en la mesa ${v.mesa} (${v.ruta})` : `«${v.titulo}» (${v.ruta})`);

try {
  const mesero = await comun.PersonalDeGuion.entrar(servidor);
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));
  const [una, otra] = servidor.mesas();
  await paso('unirse con el QR que enseña el mesero', async () => unirseConElQr(telefono, `${frente.carta}${(await mesero.darEntrada(una.numero)).rutaLlave}`));
  const recien = await mirarLo('recien-unido');
  if (recien.mesa !== una.numero) throw new Error(`Recién unido no se ve su mesa: ${JSON.stringify(recien)}`);

  await paso('recargar', () => recargar());
  const recargada = await mirarLo('tras-recargar');
  comprobar('quien se unió con el QR del mesero recarga y sigue en su mesa', recargada.mesa === una.numero, dice(recargada));

  // Sin red con el QR del mesero: se apunta lo que se ve. La copia sin red se busca por el código de la mesa, que
  // `/m/mesa` no tiene; antes de T-4.145 tampoco se veía.
  const conQr = await recargarSinRed('sin-red-qr');
  resultados.push({ nombre: 'sin red, con el QR del mesero: lo que enseña al recargar el menú', bien: null, sinJuzgar: true, detalle: `${deLaCopia(conQr)}. ${NUNCA_ESTUVO}` });
  decir(`  ≈ sin red con el QR, medido sin juzgar: ${deLaCopia(conQr)}`);

  await paso('cargar /m/mesa de nuevo', () => recargar('/m/mesa'));
  const aparte = await mirarLo('otra-pestana');
  comprobar('y al cargar /m/mesa de nuevo sigue en su mesa', aparte.mesa === una.numero, dice(aparte));

  // «Seguir en la mesa N»: escanea otra, intenta unirse y el servidor le dice que ya está en una.
  await paso('escanear otra mesa', () => escanear(telefono, `${frente.carta}/m/${otra.codigo}`, otra.numero));
  const SEGUIR = { boton: `Seguir en la mesa ${una.numero}` };
  await paso('intentar unirse a ella', () => unirse(telefono, otra.numero, async () => (await mesero.darEntrada(otra.numero)).cifras, foto, SEGUIR));
  await paso('tocar «Seguir en la mesa»', () => tocarHasta(telefono, SEGUIR, async () => !(await telefono.hay(SEGUIR))));
  const seguida = await mirarLo('tras-seguir');
  comprobar('y «Seguir en la mesa» tras escanear otra lo regresa a la suya', seguida.mesa === una.numero, dice(seguida));

  // La medida: sale de su mesa y entra a otra con las seis cifras; las mismas dos formas de cargar.
  await salir();
  await paso('escanear la otra mesa', () => escanear(telefono, `${frente.carta}/m/${otra.codigo}`, otra.numero));
  await paso('unirse con las seis cifras', () => unirse(telefono, otra.numero, async () => (await mesero.darEntrada(otra.numero)).cifras, foto));
  await paso('recargar', () => recargar());
  const conCifras = await mirarLo('cifras-tras-recargar');
  comprobar('con las seis cifras, recargar deja a la persona en su mesa', conCifras.mesa === otra.numero, dice(conCifras));
  const conCopia = await recargarSinRed('sin-red-cifras');
  comprobar('sin red, recargar la propia mesa la sigue enseñando, con su nombre y su carta', conCopia.red === 'sin red' && conCopia.nombre && conCopia.precios > 0, deLaCopia(conCopia));
  await paso('cargar /m/mesa de nuevo', () => recargar('/m/mesa'));
  const conCifrasAparte = await mirarLo('cifras-otra-pestana');
  comprobar('y con las seis cifras, cargar /m/mesa de nuevo también', conCifrasAparte.mesa === otra.numero, dice(conCifrasAparte));

  // En una pestaña de verdad, con el QR y al final: después de abrirla, en el iPhone la mirada por dentro puede caer en la
  // pestaña de antes, así que se mira con los ojos del sistema.
  await salir();
  await paso('unirse otra vez con el QR', async () => unirseConElQr(telefono, `${frente.carta}${(await mesero.darEntrada(una.numero)).rutaLlave}`));
  await paso('abrir /m/mesa en otra pestaña', () => telefono.abrir(`${frente.carta}/m/mesa`));
  const SU_MESA = `Estás en la mesa ${una.numero}`;
  await esperarA(async () => (await telefono.hay({ texto: SU_MESA })) || (await telefono.hay({ texto: 'Tu lugar en la mesa venció' })), { plazo: 30_000 });
  await esperar(3000);
  await foto('pestana-de-verdad');
  const [suMesa, conNombre] = [await telefono.hay({ texto: SU_MESA }), await telefono.hay({ texto: 'La Ceiba' })];
  comprobar(
    'y en otra pestaña de verdad, /m/mesa dice su mesa y el nombre del restaurante',
    suMesa && conNombre,
    `${suMesa ? `dice «${SU_MESA}»` : `no dice «${SU_MESA}»`}; ${conNombre ? 'dice «La Ceiba»' : 'no dice «La Ceiba»'}`,
  );
} catch (error) {
  comprobar('el guion llegó al final', false, error.message);
  decir(error.stack);
  await telefono?.captura(SALIDA, 'fallo').catch(() => undefined);
} finally {
  writeFileSync(join(SALIDA, 'recarga.json'), comun.limpio(JSON.stringify({ telefono: EN_IPHONE ? 'iPhone' : 'Android', resultados, vistas, pasos }, null, 1)));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}
const juzgadas = resultados.filter((r) => r.bien !== null);
const mal = juzgadas.filter((r) => !r.bien);
decir(`\n${juzgadas.length - mal.length} de ${juzgadas.length} comprobaciones bien.`);
process.exit(mal.length ? 1 : 0);
