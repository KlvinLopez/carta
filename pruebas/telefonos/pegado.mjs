#!/usr/bin/env node
/**
 * El toque pegado en «Mi orden» (T-4.139, para T-4.131; AC-12.7). Lo que la persona pidió en la ronda llega con la hoja ya
 * abierta y la hoja crece bajo el dedo: un toque en los 600 ms siguientes no hace nada, y el de después sí.
 *
 * La lectura de la cuenta se retiene en el camino y se suelta cuando el dedo ya va a tocar «Pedir otra vez». Cuándo creció la
 * hoja y cuándo llegó el toque lo anota la propia página: sólo cuentan los toques que sí le llegaron, y cada uno en su tramo.
 * Un toque antes de que creciera o entre 500 y 700 ms después no dice nada y se repite.
 *
 * `ROTO=1` es el control: Carta sin la guarda, así que el toque pegado cierra la hoja. Tiene que salir en rojo.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, esperarA, levantar, SALIDA } from './entorno.mjs';
import { medida, signo } from './resultados.mjs';
import { distRoto } from './roto.mjs';
import { abrirTelefono, EN_IPHONE, escanear, pasosDe, puntoDe, tocarEnPunto, tocarHasta, unirse } from './telefono.mjs';

const ROTO = process.env.ROTO === '1';
const PLATILLO = 'Guacamole de la casa';
/** Cuántos toques pegados tienen que contar, cuántos de después, y en cuántas vueltas a lo más. */
const [PEGADOS, TARDE, VUELTAS] = [3, 2, Number(process.env.VUELTAS ?? '14')];
const PEDIR = { boton: 'Pedir otra vez' };
// La guarda de `HojaOrden`: sin ella, ningún clic se frena.
// La guarda es `frenarToques` (`movimiento.ts`), que usan las hojas: rota, ninguna frena el toque (T-4.142 la cambió de sitio).
const SIN_GUARDA = [/([\w$]+)\.detail!==0&&([\w$]+)\(\)&&\(\1\.preventDefault\(\),\1\.stopPropagation\(\)\)/g, '!1&&$2()&&($1.preventDefault(),$1.stopPropagation())', 1];
const { frente, servidor, apagar } = await levantar({ dist: ROTO ? distRoto([SIN_GUARDA]) : undefined });
let telefono;
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);
const resultados = [];
const vueltas = [];
const anotar = (c) => {
  resultados.push(c);
  decir(`  ${signo(c)} ${c.nombre}${c.detalle ? `: ${c.detalle}` : ''}`);
};
const comprobar = (nombre, bien, detalle = '') => anotar({ nombre, bien, detalle });

/** Corre en la página: cuándo se leyó lo pedido en la hoja y qué clics llegaron, con su hora. */
const vigilar = (platillo) => {
  const v = (window.__pegado = { crecio: null, clics: [] });
  const mira = () => {
    if (v.crecio === null && document.querySelector('[role="dialog"]')?.innerText.includes(platillo)) v.crecio = Date.now();
  };
  new MutationObserver(mira).observe(document.body, { subtree: true, childList: true, characterData: true });
  document.addEventListener('click', (e) => v.clics.push({ t: Date.now(), en: (e.target.closest('button')?.textContent ?? e.target.nodeName).replace(/\s+/g, ' ').trim().slice(0, 30) }), true);
  mira();
};
const loVigilado = () => telefono.mirar(() => ({ ...window.__pegado, abierta: Boolean(document.querySelector('[role="dialog"]')) }));
/**
 * La página otra vez desde cero, como quien vuelve a escanear el QR de su mesa: reanuda su lugar sin la cuenta leída. Por eso
 * la persona se une con las seis cifras: quien se une con el QR del mesero pierde su lugar al volver a cargar la página
 * (hallazgo de T-4.139, que vigila `recarga.mjs`), y aquí lo que se mide es el toque.
 */
async function recargar() {
  await telefono.mirar((ruta) => {
    window.__antes = true;
    location.assign(ruta);
  }, `/m/${servidor.mesas()[0].codigo}/menu`);
  if (!(await esperarA(() => telefono.mirar(() => !window.__antes && document.readyState === 'complete').catch(() => false), { plazo: 30_000 }))) throw new Error('La página no se volvió a cargar.');
  // Recién cargada, Chrome todavía acomoda la ventana y la pantalla entra: un toque ahí no le llega a la página (run 52667504485).
  await esperar(2000);
}
const abrirMiOrden = () => tocarHasta(telefono, { empieza: 'Mi orden' }, () => telefono.hay(PEDIR));
const loPedido = () => telefono.mirar((p) => Boolean(document.querySelector('[role="dialog"]')?.innerText.includes(p)), PLATILLO);

try {
  const mesero = await comun.PersonalDeGuion.entrar(servidor);
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));
  const mesa = servidor.mesas()[0];
  await paso('escanear', () => escanear(telefono, `${frente.carta}/m/${mesa.codigo}`, mesa.numero));
  await paso('unirse con las seis cifras', () => unirse(telefono, mesa.numero, async () => (await mesero.darEntrada(mesa.numero)).cifras));
  await paso('pedir una ronda', async () => {
    await telefono.tocar({ boton: `Ver ${PLATILLO}` });
    await telefono.tocar({ empieza: 'Agregar a mi orden' });
    await telefono.tocar({ boton: 'Volver al menú' });
    await telefono.tocar({ empieza: 'Mi orden' });
    await telefono.tocar({ boton: 'Confirmar mi orden' });
    await telefono.buscar(PEDIR);
  });
  // Dónde queda «Pedir otra vez» con todo leído: ahí va el dedo.
  const punto = await paso('ver dónde queda «Pedir otra vez» con lo pedido a la vista', async () => {
    await recargar();
    await abrirMiOrden();
    if (!(await esperarA(loPedido, { plazo: 15_000 }))) throw new Error('La hoja no dice lo que se pidió.');
    await esperar(1000);
    await foto('mi-orden-con-lo-pedido');
    return puntoDe(telefono, PEDIR);
  });

  /** Cuánto se espera para soltar la lectura tras empezar el toque; negativo, se suelta antes de tocar. Se ajusta solo. */
  let adelanto = 150;
  const cuentan = (clase) => vueltas.filter((v) => v.clase === clase);
  for (let vez = 1; vez <= VUELTAS && (cuentan('pegado').length < PEGADOS || cuentan('tarde').length < TARDE); vez += 1) {
    const tarde = cuentan('pegado').length >= PEGADOS || (vez % 4 === 0 && cuentan('tarde').length < TARDE);
    const soltar = frente.retener((p) => p.metodo === 'GET' && p.ruta.endsWith('/p/cuenta'));
    await recargar();
    await abrirMiOrden();
    await esperar(700); // la hoja termina de subir
    if (await loPedido()) throw new Error('La hoja ya dice lo pedido con la cuenta retenida: no hay nada que ver llegar.');
    await telefono.mirar(vigilar, PLATILLO);
    const espera = tarde ? -1500 : adelanto;
    let sueltas;
    if (espera >= 0) {
      const toque = tocarEnPunto(telefono, punto);
      await esperar(espera);
      sueltas = soltar();
      await toque;
    } else {
      sueltas = soltar();
      await esperar(-espera);
      await tocarEnPunto(telefono, punto);
    }
    await esperar(1000);
    const v = await loVigilado();
    const clic = v.clics[0];
    const tras = clic && v.crecio !== null ? clic.t - v.crecio : null;
    const clase = tras === null || tras < 0 || (tras >= 500 && tras < 700) ? 'no cuenta' : tras < 500 ? 'pegado' : 'tarde';
    vueltas.push({ vez, clase, tras, en: clic?.en ?? null, abierta: v.abierta, sueltas });
    decir(`    vuelta ${vez}: el toque llegó ${tras === null ? 'no se sabe cuándo' : `${tras} ms tras crecer`} en «${clic?.en ?? 'nada'}»; la hoja ${v.abierta ? 'sigue abierta' : 'se cerró'} (${clase})`);
    // Que la siguiente caiga a unos 200 ms de crecida la hoja.
    if (!tarde && tras !== null) adelanto = Math.max(-300, Math.min(3000, adelanto + (tras - 200)));
    else if (!tarde && v.crecio === null) adelanto = Math.max(-300, adelanto - 300);
    if (vez === 1) await foto('tras-el-primer-toque');
  }
  const [pegados, despues] = [cuentan('pegado'), cuentan('tarde')];
  const lista = (l) => l.map((v) => `${v.tras} ms ${v.abierta ? 'sin efecto' : 'cerró'}`).join(' · ') || 'ninguno';
  // Con un toque que ya cerró la hoja o cayó en otro sitio hay dato aunque falten vueltas: eso ya es un fallo.
  const falla = (v) => !v.abierta || v.en !== 'Pedir otra vez';
  anotar(medida('un toque pegado a lo que se pidió, que acaba de llegar, no hace nada', pegados.length >= PEGADOS || pegados.some(falla), pegados.length >= PEGADOS && !pegados.some(falla), lista(pegados)));
  anotar(medida('y el botón no se queda muerto: pasados los 600 ms contesta', despues.length >= TARDE || despues.some((v) => v.abierta), despues.length >= TARDE && despues.every((v) => !v.abierta), lista(despues)));
} catch (error) {
  comprobar('el guion llegó al final', false, error.message);
  decir(error.stack);
  await telefono?.captura(SALIDA, 'fallo').catch(() => undefined);
} finally {
  writeFileSync(join(SALIDA, 'pegado.json'), comun.limpio(JSON.stringify({ telefono: EN_IPHONE ? 'iPhone' : 'Android', roto: ROTO, resultados, vueltas, pasos }, null, 1)));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}
const mal = resultados.filter((r) => !r.bien);
decir(`\n${resultados.length - mal.length} de ${resultados.length} comprobaciones bien.`);
process.exit(mal.length ? 1 : 0);
