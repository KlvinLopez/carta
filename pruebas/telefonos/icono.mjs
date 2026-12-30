#!/usr/bin/env node
/**
 * TEMPORAL (T-4.139, para T-4.159): qué hace iOS con el manifiesto según cómo llegue la página. No prueba Carta: mide.
 * `PASOS=forma-A` la app como está; `forma-B` el manifiesto del personal ya en el HTML (y después, en una segunda visita con
 * el service worker puesto); `forma-C` el HTML sin manifiesto y un módulo que lo pone antes de pintar (y después, desde una
 * mesa). Lo que quedó en la pantalla de inicio se lee del propio acceso que guardó iOS (`WebClips/…/Info.plist`).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { comun, decir, esperar, esperarA, levantar, SALIDA, secreto } from './entorno.mjs';
import { abrirTelefono, EN_IPHONE, pasosDe } from './telefono.mjs';

const FORMA = /forma-([ABC])/.exec(process.env.PASOS ?? '')?.[1] ?? 'A';
const { frente, servidor, apagar } = await levantar();
let telefono;
const { paso, foto } = pasosDe(() => telefono, SALIDA);
const ver = (nombre) => foto(nombre);
const t0 = Date.now();
const informes = [];
const documentos = [];
const tabla = [];
const mesa = servidor.mesas()[0];
const STAFF = `/staff/${comun.SLUG}`;
const PERSONAL = `${STAFF}/app.webmanifest`;
const html = readFileSync(join(servidor.dist, 'index.html'), 'utf8');
const ENLACE = '<link rel="manifest" href="/manifest.webmanifest" />';
const TITULO = 'name="apple-mobile-web-app-title" content="Carta"';
if (!html.includes(ENLACE) || !html.includes(TITULO)) throw new Error('El index.html ya no trae el manifiesto o el título como se esperaba.');

// El informe: lo que la página sabe de sí misma cuando la abre el ícono. No manda ningún valor, sólo nombres y códigos.
const INFORMA = `const r = await fetch('/api/v1/op/personal/${comun.SLUG}').then((x) => x.status, () => 0);
await fetch('/t4139-informe', { method: 'POST', body: JSON.stringify({ ruta: location.pathname, standalone: navigator.standalone ?? null, modoApp: matchMedia('(display-mode: standalone)').matches, guardado: Object.keys(localStorage), op: r, manifiesto: document.querySelector('link[rel="manifest"]')?.getAttribute('href') ?? null }) });`;
const conInforme = (h) => h.replace('</head>', '<script type="module" src="/t4139-informa.js"></script></head>');
frente.paginas.set('/t4139-informa.js', { tipo: 'text/javascript', cuerpo: INFORMA });
frente.paginas.set('/t4139-informe', (peticion, salida) => {
  let cuerpo = '';
  peticion.on('data', (t) => (cuerpo += t));
  peticion.on('end', () => {
    informes.push({ t: Date.now(), ...JSON.parse(cuerpo || '{}') });
    salida.writeHead(204).end();
  });
});
const servir = (ruta, cuerpo) =>
  frente.paginas.set(ruta, (peticion, salida) => {
    documentos.push({ t: Date.now(), ruta });
    salida.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' }).end(cuerpo);
  });
// Lo que abre el ícono de la carta. El del personal se lee en su propia ruta.
servir('/', conInforme(html));

if (FORMA === 'B') {
  const puesto = html.replace(ENLACE, `<link rel="manifest" href="${PERSONAL}" />`).replace(TITULO, 'name="apple-mobile-web-app-title" content="Personal"');
  servir(STAFF, conInforme(puesto));
}
if (FORMA === 'C') {
  // El módulo tarda 300 ms, como el de la app: llega después del HTML y antes de que la app pinte.
  const pone = (manifiesto, nombre) => `const l = document.createElement('link'); l.rel = 'manifest'; l.href = '${manifiesto}'; document.head.appendChild(l); document.querySelector('meta[name="apple-mobile-web-app-title"]').content = '${nombre}';`;
  const sin = (modulo) => conInforme(html.replace(ENLACE, '').replace('<script type="module"', `<script type="module" src="${modulo}"></script><script type="module"`));
  for (const [modulo, manifiesto, nombre] of [['/t4139-personal.js', PERSONAL, 'Personal'], ['/t4139-carta.js', '/manifest.webmanifest', 'Carta']]) {
    frente.paginas.set(modulo, (peticion, salida) => setTimeout(() => salida.writeHead(200, { 'content-type': 'text/javascript' }).end(pone(manifiesto, nombre)), 300));
  }
  servir(STAFF, sin('/t4139-personal.js'));
  servir(`/m/${mesa.codigo}`, sin('/t4139-carta.js'));
} else if (FORMA === 'A') servir(STAFF, conInforme(html));

const clips = () => join(homedir(), 'Library/Developer/CoreSimulator/Devices', process.env.UDID ?? '', 'data/Library/WebClips');
const hay = () => (EN_IPHONE && existsSync(clips()) ? readdirSync(clips()).filter((d) => d.endsWith('.webclip')) : []);
const acceso = (nuevo) => {
  const texto = execFileSync('plutil', ['-p', join(clips(), nuevo, 'Info.plist')], { encoding: 'utf8' });
  const de = (clave) => new RegExp(`"${clave}" => (?:"([^"]*)"|(\\S+))`).exec(texto)?.slice(1).find(Boolean) ?? 'no está';
  return { nombre: de('Title'), url: de('URL').replace(/^https:\/\/[^/]+/, ''), pantallaCompleta: de('FullScreen'), claves: [...texto.matchAll(/^\s{2}"([^"]+)" =>/gm)].map((m) => m[1]).join(',') };
};
const codigoDeAparato = () => telefono.mirar(() => /[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}/.exec(document.querySelector('[aria-label^="Código QR de "]')?.getAttribute('aria-label') ?? '')?.[0] ?? null).catch(() => null);
const manifiestos = (desde) => frente.peticiones.filter((p) => p.t >= desde && p.ruta.endsWith('webmanifest')).map((p) => `${p.ruta.replace(comun.SLUG, '<slug>')} a +${((p.t - desde) / 1000).toFixed(1)} s`);
const enPagina = () => telefono.mirar(() => `${document.querySelector('link[rel="manifest"]')?.getAttribute('href') ?? 'ninguno'} · «${document.querySelector('meta[name="apple-mobile-web-app-title"]')?.content}» · worker ${navigator.serviceWorker?.controller ? 'puesto' : 'no'}`).catch(() => 'sin leer');

/** Agrega a Inicio desde la página que se ve y dice qué guardó iOS. */
async function poner(como, desde) {
  const antes = hay();
  const pagina = await enPagina();
  const alTocar = Date.now();
  await paso(`${como}: Compartir → Agregar a Inicio`, () => telefono.ponerEnInicio(ver));
  let nuevo = null;
  await esperarA(async () => Boolean((nuevo = hay().find((d) => !antes.includes(d)))), { plazo: 20_000 });
  const guardado = nuevo ? acceso(nuevo) : null;
  const fila = { como, pagina, guardado, pedidos: manifiestos(desde), agregadoA: ((alTocar - desde) / 1000).toFixed(1) };
  tabla.push(fila);
  decir(`  TABLA ${como}: la página tenía ${pagina}; iOS guardó ${guardado ? `nombre «${guardado.nombre}», abre «${guardado.url}», sin barra de Safari: ${guardado.pantallaCompleta}` : 'NADA'}; manifiestos pedidos desde que se abrió: ${fila.pedidos.join(', ') || 'ninguno'} (se tocó «Compartir» a +${fila.agregadoA} s)`);
  if (guardado) decir(`    claves del acceso: ${guardado.claves}`);
  return fila;
}
async function abrirPuesto(fila) {
  if (!fila.guardado) return;
  const desde = Date.now();
  await paso('abrirlo desde el ícono', () => telefono.abrirIcono(fila.guardado.nombre, ver));
  // En una Mac cargada, la app del ícono tarda más de un minuto en cargar.
  await esperarA(async () => informes.some((i) => i.t >= desde), { plazo: 120_000, paso: 1000 });
  await esperar(2000);
  await ver(`icono-${tabla.length}`);
  const i = informes.filter((x) => x.t >= desde).at(-1);
  const pidio = frente.peticiones.filter((p) => p.t >= desde && p.ruta.startsWith('/api/v1/op/personal/')).map((p) => `${p.estado} ${p.conCookie ? 'con' : 'sin'} cookie`);
  decir(`  TABLA ${fila.como}, al abrir el ícono: ${i ? `ruta ${i.ruta.replace(comun.SLUG, '<slug>')}, navigator.standalone ${i.standalone}, display-mode standalone ${i.modoApp}, claves guardadas [${i.guardado.join(', ')}], el aparato del personal contesta ${i.op}` : 'la página no informó'}; peticiones del personal desde el ícono: ${pidio.join(', ') || 'ninguna'}; manifiestos al abrirlo: ${manifiestos(desde).join(', ') || 'ninguno'}`);
}

try {
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));
  let desde = Date.now();
  await paso('el personal abre su enlace y autoriza el teléfono', async () => {
    await telefono.abrir(`${frente.carta}${STAFF}`);
    let codigo = null;
    await esperarA(async () => Boolean((codigo = await codigoDeAparato())), { plazo: 90_000 });
    await telefono.cerrarConsejo?.();
    await servidor.aprobarAparato(secreto(codigo, 'codigo-de-aparato'), `Forma ${FORMA}`);
    await telefono.buscar({ boton: 'Entrar como Marisol' }, { plazo: 60_000 });
  });
  await esperar(3000);
  if (EN_IPHONE) {
    const primero = await poner(`${FORMA}, primera visita`, desde);
    await abrirPuesto(primero);
    if (FORMA === 'B') {
      await telefono.volverASafari();
      desde = Date.now();
      await telefono.abrir(`${frente.carta}${STAFF}`);
      await esperar(4000);
      await poner('B, segunda visita con el worker', desde);
    }
    if (FORMA === 'C') {
      await telefono.volverASafari();
      desde = Date.now();
      await telefono.abrir(`${frente.carta}/m/${mesa.codigo}`);
      await esperar(6000);
      await poner('C, desde una mesa', desde);
    }
  } else {
    decir(`  ensayo: la página tenía ${await enPagina()}; manifiestos ${manifiestos(desde).join(', ')}`);
    await telefono.abrir(`${frente.carta}/`);
    await esperarA(async () => informes.length > 0, { plazo: 30_000 });
    decir(`  ensayo: informe ${JSON.stringify(informes.at(-1) ?? null)}`);
  }
} catch (error) {
  decir(`  ✗ el guion no llegó al final: ${error.message}`);
  decir(error.stack);
  process.exitCode = 1;
  if (telefono) await ver('fallo').catch(() => undefined);
} finally {
  writeFileSync(join(SALIDA, 'icono.json'), comun.limpio(JSON.stringify({ forma: FORMA, inicio: t0, tabla, informes, documentos: documentos.map((d) => ({ ...d, ruta: d.ruta.replace(mesa.codigo, '<código>') })) }, null, 1)));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}
