#!/usr/bin/env node
/**
 * Capturas de T-4.114: los textos legales donde los lee quien come, contra uvicorn con dos workers, base nueva y la semilla.
 *
 *   npm --prefix frontend ci && npm --prefix frontend run build
 *   node frontend/scripts/capturas-textos.mjs <carpeta>                   # publicados, con los tres datos inventados
 *   node frontend/scripts/capturas-textos.mjs <carpeta> --sin-publicar    # como sale hoy
 *   node frontend/scripts/capturas-textos.mjs <carpeta> --sin-publicar --dist <otro frontend/dist>
 *
 * La hoja para unirse sale cuatro veces por tamaño: con y sin teclado, con y sin «Ese código no es». El teclado es de mentira
 * (el bloque gris): lo que un iPhone haga distinto sólo lo dice un iPhone. Las dos últimas órdenes son para comparar, píxel
 * por píxel, este build con el de la base: sin publicar tienen que salir iguales. Una foto puede dar unos pocos píxeles de
 * ruido: se repite, y si es ruido la diferencia no vuelve a salir ahí.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { abrirCantidadYNota, abrirMiMesa, abrirNavegador, ComensalHttp, decir, esperar, PersonalDeGuion, prepararServidor } from './comun.mjs';
import { tecladoDeMentira } from './teclado-de-mentira.mjs';
import { DATOS_LEGALES_DE_PRUEBA } from './verificar-todo.mjs';

const [carpeta, ...opciones] = process.argv.slice(2);
if (!carpeta || carpeta.startsWith('--')) {
  decir('Falta la carpeta: node frontend/scripts/capturas-textos.mjs <carpeta> [--sin-publicar] [--dist <carpeta>]');
  process.exit(2);
}
const salida = resolve(carpeta);
mkdirSync(salida, { recursive: true });
const publicados = !opciones.includes('--sin-publicar');
const dist = opciones.includes('--dist') ? resolve(opciones[opciones.indexOf('--dist') + 1]) : undefined;

/** [ancho, alto, lo que tapa el teclado]: el más justo, 320 × 548 (AC-49.9). */
const TAMANOS = [
  [375, 667, 310],
  [375, 548, 288],
  [320, 548, 288],
];

const servidor = await prepararServidor({ dist, entorno: publicados ? { LEGAL_PUBLICAR: 'si', ...DATOS_LEGALES_DE_PRUEBA } : {} });
let navegador;
try {
  navegador = await abrirNavegador();
  const personal = await PersonalDeGuion.entrar(servidor);
  const mesas = servidor.mesas();
  const { origen } = servidor;
  // Cada tamaño usa dos mesas suyas; la última es para el aviso que llega tarde.
  await Promise.all(TAMANOS.map((t, i) => recorrer(t, mesas[2 * i], mesas[2 * i + 1])));
  if (publicados) await avisoTardio(mesas[6]);

  async function abrir([ancho, alto, tapa]) {
    const contexto = await navegador.newContext({ viewport: { width: ancho, height: alto }, hasTouch: true, reducedMotion: 'reduce', serviceWorkers: 'block', locale: 'es-MX', deviceScaleFactor: 2 });
    await contexto.addInitScript(tecladoDeMentira, { tapa, desplazada: 0 });
    const p = await contexto.newPage();
    const foto = async (nombre, opc = {}) => {
      await esperar(400); // con movimiento reducido todo lleva 1 ms de transición; y las fotos terminan de pintarse
      await p.evaluate((alto) => {
        document.getElementById('teclado-dibujado')?.remove();
        if (!window.__teclado.arriba()) return;
        const e = document.createElement('div');
        e.id = 'teclado-dibujado';
        e.style.cssText = `position:fixed;left:0;right:0;bottom:0;height:${alto}px;z-index:999;background:#9aa;pointer-events:none`;
        document.body.append(e);
      }, tapa);
      await p.screenshot({ path: join(salida, `${nombre}-${ancho}x${alto}.png`), ...opc });
    };
    return { contexto, p, foto, boton: (name) => p.getByRole('button', { name }) };
  }

  async function agregarGuacamole({ p, boton }) {
    await boton(/^Ver Guacamole/).first().click();
    await boton(/^Agregar · /).click();
    await p.getByText('Agregado a tu orden').waitFor();
    await boton('Volver al menú').click();
    await abrirMiMesa(p);
    await abrirCantidadYNota(p);
    await p.getByLabel('Nota para la cocina').waitFor();
  }

  async function recorrer(tamano, mesa, otra) {
    const t = await abrir(tamano);
    const { p, foto, boton } = t;
    const textos = () => (publicados ? p.getByRole('link', { name: /^condiciones$/i }).first().waitFor({ state: 'attached' }) : null);
    await p.goto(origen);
    await p.getByRole('heading', { name: 'Carta' }).waitFor();
    await textos();
    await foto('portada');

    await p.goto(`${origen}/m/${mesa.codigo}/menu`);
    await boton(/^Unirme a la mesa/).waitFor();
    await textos();
    await foto('menu');
    for (let i = 0; i < 2; i++) await p.evaluate(() => scrollTo(0, 1e6)).then(() => esperar(500)); // crece al acercarse
    await foto('pie');
    await p.evaluate(() => scrollTo(0, 0));

    const { cifras } = await personal.darEntrada(mesa.numero);
    await boton(/^Unirme a la mesa/).click();
    const campo = p.getByLabel('Las seis cifras de la entrada');
    const soltar = () => campo.evaluate((e) => e.blur());
    await campo.focus();
    await foto('unirme-con-teclado');
    await soltar();
    await foto('unirme');
    await esperar(600); // la hoja recién abierta no contesta al toque pegado
    await campo.fill(cifras === '000000' ? '111111' : '000000');
    await boton('Entrar a la mesa').click();
    await p.getByRole('alert').waitFor();
    await campo.focus();
    await foto('unirme-error-con-teclado');
    await soltar();
    await foto('unirme-error');
    await campo.fill(cifras);
    await boton('Entrar a la mesa').click();
    await boton(/^Mi orden/).waitFor();
    await soltarFoco(p);
    await foto('en-la-mesa');
    await agregarGuacamole(t);
    await foto('nota');
    await boton('Mis ajustes').last().click();
    await foto('ajustes');

    const { rutaLlave } = await personal.darEntrada(otra.numero);
    await p.goto(origen + rutaLlave);
    await boton('Unirme a la mesa').waitFor();
    await textos();
    await foto('llave', { fullPage: true });
    await esperar(600);
    await boton('Unirme a la mesa').click();
    await boton('Cambiarme a esta mesa').waitFor();
    await foto('cambiarme', { fullPage: true });
    await t.contexto.close();
  }

  async function avisoTardio(mesa) {
    const t = await abrir(TAMANOS[0]);
    const { p, foto, boton } = t;
    let llegan;
    const puerta = new Promise((sigue) => (llegan = sigue));
    await p.route('**/api/v1/p/textos', (r) => puerta.then(() => r.continue()));
    const { cifras } = await personal.darEntrada(mesa.numero);
    await p.goto(`${origen}/m/${mesa.codigo}/menu`);
    await boton(/^Unirme a la mesa/).click();
    await p.getByLabel('Las seis cifras de la entrada').fill(cifras);
    await boton('Entrar a la mesa').click();
    await boton(/^Mi orden/).waitFor();
    await ComensalHttp.sentar(servidor, personal, mesa);
    await p.getByText(/^Entró/).waitFor();
    llegan();
    await boton('Leer el aviso').waitFor();
    await foto('tarde-tarjeta');
    await esperar(600);
    await boton('Leer el aviso').click();
    await foto('tarde-aviso');
    await boton('Entendido').scrollIntoViewIfNeeded();
    await foto('tarde-aviso-abajo');
    await t.contexto.close();
  }
} finally {
  await navegador?.close();
  await servidor.detener();
}
decir(`Capturas en ${salida}`);

function soltarFoco(p) {
  return p.evaluate(() => document.activeElement?.blur());
}
