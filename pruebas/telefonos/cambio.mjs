#!/usr/bin/env node
/**
 * Cambiarse de mesa (T-4.100; P1 parte C, AC-34.6): un comensal sentado y sin nada pedido escanea el QR de otra mesa, entra
 * con su llave y toca «Cambiarme a esta mesa», cinco veces seguidas de mesa en mesa. Después, con algo ya pedido, Carta lo
 * deja donde estaba y le dice por qué. Quién está en qué mesa se lee en la base, no en la pantalla.
 *
 * `ROTO=1` es el control: el mismo guion con un build que, al tocar el botón, no pide el cambio. Tiene que salir en rojo.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, esperarA, levantar, SALIDA } from './entorno.mjs';
import { distRoto } from './roto.mjs';
import { abrirTelefono, escanear, pasosDe, unirse } from './telefono.mjs';

const ROTO = process.env.ROTO === '1';
const VUELTAS = Math.min(Number(process.env.VUELTAS ?? '5'), 5);
const { frente, servidor, apagar } = await levantar({ dist: ROTO ? distRoto([['cambiarme:!0', 'cambiarme:!1']]) : undefined });
let telefono;
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);
const resultados = [];
const comprobar = (nombre, bien, detalle = '') => {
  resultados.push({ nombre, bien, detalle });
  decir(`  ${bien ? '✓' : '✗'} ${nombre}${detalle ? `: ${detalle}` : ''}`);
};
/** En qué mesas hay alguien sentado: el único comensal de la corrida. */
const dondeEsta = () => servidor.sql(`select string_agg(m.numero::text, ',' order by m.numero) from miembro_sesion x join sesion_grupal s on s.id = x.sesion_id join mesa m on m.id = s.mesa_id where x.estado = 'activo' and s.fin is null`);

try {
  const mesas = servidor.mesas();
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));
  const lupita = await comun.PersonalDeGuion.entrar(servidor, { persona: 'Lupita', aparato: 'El del guion' });
  const entrarA = (mesa, llega) => async () => {
    await escanear(telefono, `${frente.carta}/m/${mesa.codigo}`, mesa.numero);
    await unirse(telefono, mesa.numero, async () => (await lupita.darEntrada(mesa.numero)).cifras, undefined, llega);
  };
  await paso(`sentarse en la mesa ${mesas[0].numero}`, entrarA(mesas[0]));

  const fue = [];
  for (let v = 1; v <= VUELTAS; v += 1) {
    const de = mesas[v - 1].numero;
    const a = mesas[v];
    await paso(`de la mesa ${de} a la ${a.numero}`, async () => {
      await entrarA(a, { boton: 'Cambiarme a esta mesa' })();
      if (v === 1) {
        await foto('ya-estas-en-otra');
        comprobar('dice en qué mesa estás y ofrece quedarte', (await telefono.hay({ boton: `Seguir en la mesa ${de}` })) && dondeEsta() === String(de), `sentado en la ${dondeEsta()}`);
      }
      await telefono.tocar({ boton: 'Cambiarme a esta mesa' });
      fue.push(await esperarA(async () => dondeEsta() === String(a.numero), { plazo: 20_000 }));
      if (fue.at(-1)) await telefono.buscar({ empieza: 'Mi mesa' });
    });
    if (!fue.at(-1)) break;
  }
  const bien = fue.filter(Boolean).length;
  comprobar(`«Cambiarme a esta mesa» lo cambió ${VUELTAS} de ${VUELTAS} veces`, bien === VUELTAS, `${bien} de ${VUELTAS}; ahora está en la ${dondeEsta()}`);
  if (bien < VUELTAS) throw new Error('Sin poder cambiarse no se sigue.');

  const aqui = mesas[VUELTAS].numero;
  await paso('pide algo y lo confirma', async () => {
    await telefono.tocar({ boton: 'Ver Guacamole de la casa' });
    await telefono.tocar({ empieza: 'Agregar a mi orden' });
    await telefono.tocar({ boton: 'Volver al menú' });
    await telefono.tocar({ empieza: 'Mi orden' });
    await telefono.tocar({ boton: 'Confirmar mi orden' });
    if (!(await esperarA(() => servidor.sql('select count(*) from comanda') === '1', { plazo: 15_000 }))) throw new Error('La orden no salió.');
  });
  await paso('escanea otra mesa con eso pedido', entrarA(mesas[VUELTAS + 1], { boton: `Seguir en la mesa ${aqui}` }));
  await telefono.textoEnLaPagina('Tienes pedidos en la mesa');
  await esperar(600); // la hoja de «Unirme» termina de irse
  await foto('con-algo-pedido');
  const dice = await telefono.mirar(() => document.body.innerText);
  comprobar('con algo pedido no ofrece cambiarse, dice por qué y te deja donde estabas', !(await telefono.hay({ boton: 'Cambiarme a esta mesa' })) && /Tienes pedidos en la mesa/.test(dice) && dondeEsta() === String(aqui), `sentado en la ${dondeEsta()}`);
  await paso('vuelve a su mesa', async () => {
    await telefono.tocar({ boton: `Seguir en la mesa ${aqui}` });
    await telefono.textoEnLaPagina(`Estás en la mesa ${aqui}`);
  });
  comprobar('«Seguir en la mesa» lo regresa a la suya', dondeEsta() === String(aqui));
} catch (error) {
  comprobar('el guion llegó al final', false, error.message);
  decir(error.stack);
} finally {
  writeFileSync(join(SALIDA, 'cambio.json'), comun.limpio(JSON.stringify({ roto: ROTO, resultados, pasos }, null, 1)));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}
const mal = resultados.filter((r) => !r.bien);
decir(`\n${resultados.length - mal.length} de ${resultados.length} comprobaciones bien.`);
process.exit(mal.length ? 1 : 0);
