#!/usr/bin/env node
/**
 * Con un aviso de la mesa a la vista se puede salir de la pantalla (T-4.156, AC-42.15): el toque en la flecha del platillo
 * regresa al menú y el toque en «Mi mesa» abre la mesa. El dedo va al centro del control, haya lo que haya encima. El aviso
 * es «Entró Beto», que llega con el platillo ya abierto.
 *
 * `ROTO=1` es el control: el build deja de decirle a los avisos dónde acaba la salida, así que vuelven arriba de la
 * pantalla, como antes, y se quedan con el toque. Tiene que salir en rojo.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, esperarA, levantar, SALIDA } from './entorno.mjs';
import { medida, signo } from './resultados.mjs';
import { distRoto } from './roto.mjs';
import { abrirTelefono, escanear, pasosDe, puntoDe, tocarEnPunto, unirse } from './telefono.mjs';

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
      const salida = [...document.querySelectorAll('[data-salida]')].find((b) => (b.getAttribute('aria-label') ?? b.textContent).trim() === nombre);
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

  // En el control la flecha no responde: se vuelve al menú por la dirección para mirar también «Mi mesa».
  if (!flecha.paso) await paso('volver al menú', () => telefono.mirar(() => window.history.back()));
  await paso('el menú con el aviso', async () => {
    await telefono.textoEnLaPagina(AVISO);
    // El menú vuelve donde estaba; «Mi mesa» está arriba del todo.
    await telefono.mirar(() => window.scrollTo(0, 0));
    await esperar(1500);
  });
  await foto('menu-con-aviso');
  const enElMenu = await comoQueda('Mi mesa');
  const miMesa = await salir({ empieza: 'Mi mesa' }, () => telefono.mirar((t) => document.querySelector('h1')?.textContent.trim() === t, `Estás en la mesa ${mesa.numero}`));
  comprobar('y un toque en «Mi mesa» abre la mesa', Boolean(enElMenu.aviso), miMesa.paso, `${toques(miMesa)}; ${dicho(enElMenu)}`);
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
