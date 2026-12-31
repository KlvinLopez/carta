#!/usr/bin/env node
/**
 * Con un aviso de la mesa a la vista se puede salir de la pantalla (T-4.156, AC-42.15; con las páginas de T-4.147, AC-50.25):
 * la flecha del platillo regresa al menú, la campana del menú y la de «Mi mesa» abren «¿Qué necesitas?», y la flecha de «Mi
 * mesa» regresa al menú. El dedo va al centro del control, haya lo que haya encima. El aviso es «Entró Beto», que llega con
 * el platillo ya abierto. También «atrás» del teléfono: cierra «Mi mesa» y deja a la persona en el menú de su mesa.
 *
 * `ROTO=1` es el control: el build deja de decirle a los avisos dónde acaba la salida, así que vuelven arriba de la
 * pantalla, como antes, y se quedan con el toque. Tiene que salir en rojo.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, esperarA, levantar, SALIDA } from './entorno.mjs';
import { medida, signo } from './resultados.mjs';
import { distRoto } from './roto.mjs';
import { abrirMiMesa, abrirTelefono, AL_MENU, CAMPANA, escanear, pasosDe, puntoDe, tocarEnPunto, unirse } from './telefono.mjs';

const ROTO = process.env.ROTO === '1';
const { frente, servidor, apagar } = await levantar({ dist: ROTO ? distRoto(['--bajo-la-salida']) : undefined });
let telefono;
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);
const resultados = [];
const comprobar = (nombre, hayDato, bien, detalle = '') => {
  const una = medida(nombre, hayDato, bien, detalle);
  resultados.push(una);
  decir(`  ${signo(una)} ${nombre}${detalle ? `: ${detalle}` : ''}`);
};
const AVISO = 'Entró Beto';

/** Dónde quedaron la salida y el aviso, y qué hay en el centro de la salida. */
const comoQueda = (nombre) =>
  telefono.mirar(
    (nombre, texto) => {
      // El último: el menú sigue montado debajo de una página, con su campana.
      const salida = [...document.querySelectorAll('button[data-salida]')].filter((b) => (b.getAttribute('aria-label') ?? b.textContent).trim().startsWith(nombre)).at(-1);
      const aviso = [...document.querySelectorAll('p')].find((p) => p.textContent.trim() === texto)?.parentElement;
      if (!salida) return { salida: null, aviso: Boolean(aviso) };
      const [s, a] = [salida.getBoundingClientRect(), aviso?.getBoundingClientRect()];
      const encima = document.elementFromPoint(s.x + s.width / 2, s.y + s.height / 2);
      return {
        salida: [Math.round(s.top), Math.round(s.bottom)],
        aviso: a ? [Math.round(a.top), Math.round(a.bottom)] : null,
        libre: salida.contains(encima),
      };
    },
    nombre,
    AVISO,
  );
const dicho = (v) => `la salida de ${v.salida?.join(' a ') ?? '?'}, el aviso ${v.aviso ? `de ${v.aviso.join(' a ')}` : 'no está'}; en el centro de la salida, ${v.libre ? 'la salida' : 'otra cosa'}`;

/** El dedo en el centro de `que`, hasta dos veces (un toque perdido es de la máquina, y se dice). ¿Pasó `listo`? */
async function salir(que, listo) {
  for (let vez = 1; vez <= 2; vez += 1) {
    await tocarEnPunto(telefono, await puntoDe(telefono, que));
    if (await esperarA(listo, { plazo: 6000 })) return { paso: true, vez };
    await esperar(1000);
  }
  return { paso: false, vez: 2 };
}
const enUnaPagina = () => telefono.mirar(() => document.querySelector('main[data-pagina]') !== null);
const abrioLaHoja = () => telefono.mirar(() => /¿Qué necesitas\?/.test(document.querySelector('[role="dialog"]')?.textContent ?? ''));
async function cerrarLaHoja() {
  await telefono.tocar({ boton: 'Cerrar' });
  await esperarA(async () => !(await abrioLaHoja()), { plazo: 6000 });
  await esperar(800);
}
const toques = (r) => (r.paso ? `al toque ${r.vez}` : 'no en dos toques');

try {
  const [mesa] = servidor.mesas();
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));
  const lupita = await comun.PersonalDeGuion.entrar(servidor, { persona: 'Lupita', aparato: 'El del guion' });
  await paso('escanear la mesa', () => escanear(telefono, `${frente.carta}/m/${mesa.codigo}`, mesa.numero));
  await paso('unirse con las seis cifras', () => unirse(telefono, mesa.numero, async () => (await lupita.darEntrada(mesa.numero)).cifras));
  await paso('abrir un platillo', async () => {
    await telefono.tocar({ boton: 'Ver Guacamole de la casa' });
    await telefono.buscar({ boton: 'Volver al menú' });
  });
  await paso('entra alguien más a la mesa', async () => {
    const beto = await comun.ComensalHttp.sentar(servidor, lupita, mesa);
    await beto.http.pedir('PATCH', '/miembro', { alias: 'Beto' });
    await telefono.textoEnLaPagina(AVISO);
    await esperar(1500);
  });
  await foto('platillo-con-aviso');

  const enElPlatillo = await comoQueda('Volver al menú');
  const flecha = await salir({ boton: 'Volver al menú' }, async () => (await telefono.mirar(() => !location.pathname.includes('/platillo/'))) === true);
  comprobar('con el aviso a la vista, un toque en la flecha del platillo regresa al menú', Boolean(enElPlatillo.aviso), flecha.paso, `${toques(flecha)}; ${dicho(enElPlatillo)}`);

  // En el control la flecha no responde: se vuelve al menú por la dirección para mirar también lo demás.
  if (!flecha.paso) await paso('volver al menú', () => telefono.mirar(() => window.history.back()));
  await paso('el menú con el aviso', async () => {
    await telefono.textoEnLaPagina(AVISO);
    // El menú vuelve donde estaba; la campana está arriba del todo.
    await telefono.mirar(() => window.scrollTo(0, 0));
    await esperar(1500);
  });
  await foto('menu-con-aviso');
  const enElMenu = await comoQueda(CAMPANA.empieza);
  const campana = await salir(CAMPANA, abrioLaHoja);
  comprobar('y un toque en la campana del menú abre «¿Qué necesitas?»', Boolean(enElMenu.aviso), campana.paso, `${toques(campana)}; ${dicho(enElMenu)}`);
  if (campana.paso) await cerrarLaHoja();

  await paso('abrir «Mi mesa»', () => abrirMiMesa(telefono));
  await foto('mi-mesa-con-aviso');
  const enLaCampana = await comoQueda(CAMPANA.empieza);
  const otraCampana = await salir(CAMPANA, abrioLaHoja);
  comprobar('en «Mi mesa», un toque en su campana abre «¿Qué necesitas?»', Boolean(enLaCampana.aviso), otraCampana.paso, `${toques(otraCampana)}; ${dicho(enLaCampana)}`);
  if (otraCampana.paso) await cerrarLaHoja();
  const enLaFlecha = await comoQueda(AL_MENU.boton);
  const aMenu = await salir(AL_MENU, async () => !(await enUnaPagina()));
  comprobar('y un toque en su flecha regresa al menú', Boolean(enLaFlecha.aviso), aMenu.paso, `${toques(aMenu)}; ${dicho(enLaFlecha)}`);
  if (!aMenu.paso) await telefono.mirar(() => window.history.back());

  // «Atrás» del teléfono. Primero en un platillo, que ya lo hacía: sin eso, un botón que el guion no encuentra parecería de Carta.
  await esperar(1500);
  await telefono.tocar({ boton: 'Ver Guacamole de la casa' });
  await telefono.buscar(AL_MENU);
  await esperar(1000);
  await telefono.atras();
  const responde = await esperarA(() => telefono.mirar(() => location.pathname.endsWith('/menu')), { plazo: 8000 });
  await esperar(1500);
  let atras = false;
  if (responde) {
    await abrirMiMesa(telefono);
    await telefono.atras();
    atras = await esperarA(() => telefono.mirar(() => location.pathname.endsWith('/menu') && !document.querySelector('main[data-pagina]')), { plazo: 8000 });
    await esperar(1000);
    atras &&= await telefono.hay(CAMPANA);
  }
  comprobar('«atrás» del teléfono cierra «Mi mesa» y deja en el menú de la mesa', responde, atras, responde ? await telefono.mirar(() => location.pathname.replace(/\/m\/[^/]+/, '/m/<código>')) : '«atrás» no respondió ni en un platillo');
  await foto('tras-atras');
} catch (error) {
  comprobar('el guion llegó al final', true, false, error.message);
  decir(error.stack);
  await telefono?.captura(SALIDA, 'fallo').catch(() => undefined);
} finally {
  writeFileSync(join(SALIDA, 'flecha.json'), comun.limpio(JSON.stringify({ roto: ROTO, resultados, pasos }, null, 1)));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}
const mal = resultados.filter((r) => r.bien !== true);
decir(`\n${resultados.length - mal.length} de ${resultados.length} comprobaciones bien.`);
process.exit(mal.length ? 1 : 0);
