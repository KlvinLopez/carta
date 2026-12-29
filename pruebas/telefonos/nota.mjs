#!/usr/bin/env node
/**
 * La nota para la cocina (T-4.100; AC-10.6, tarjeta B46): escribirla con el teclado en pantalla y tocar «Confirmar mi
 * orden» **sin cerrarlo**. ¿Llega a la comanda que lee el mesero? En Safari de iOS (`UDID=…`) o en Chrome de Android.
 *
 * Una persona sola en la mesa pide varias rondas. En las pares cierra el teclado antes de confirmar y en las impares no:
 * las que lo cierran son el control de que el guion sabe ver una nota que sí llega. Lo que cuenta es lo que ve el mesero
 * (`GET /op/comandas`) y lo que guardó la base, no lo que se ve en el teléfono.
 *
 * Con `PASOS=notas,vaiven`, también el vaivén (T-4.97): con la red lenta escribe la nota, la borra y la vuelve a escribir mientras el primer guardado
 * sigue en camino, y confirma. A la cocina tiene que llegar la que se ve en el campo. Su control fue el código de
 * antes de ese arreglo (`00a0ea83`), que en el iPhone mandó la orden sin nota 5 de 5 veces. Para repetirlo: LEEME, «el código de otra rama».
 *
 * `ROTO=1` es el control: Carta da por vacía toda nota al mandarla, así que ninguna llega. Sale con 1 si alguna nota no llegó.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, esperarA, levantar, PRODUCTO, SALIDA } from './entorno.mjs';
import { distRoto } from './roto.mjs';
import { abrirTelefono, EN_IPHONE, escanear, pasosDe, tocarUnirme, unirseConElQr } from './telefono.mjs';

const PASOS = (process.env.PASOS || 'notas').split(',');
/** `PASOS=notas,largo`: 26 rondas, para contar los toques en «Pedir otra vez» con la hoja abierta, donde se perdió uno. */
const LARGO = PASOS.includes('largo');
const vueltas = PASOS.includes('notas') ? Number(process.env.VUELTAS ?? (LARGO ? '13' : '5')) : 0;
/** La mitad confirma al final y la otra mitad confirma primero. */
const VAIVENES = PASOS.includes('vaiven') ? Number(process.env.VAIVENES ?? '10') : 0;
const PLATILLO = 'Guacamole de la casa';

/** Lo que pasa en la página, visto desde la página: no cambia el foco ni detiene ningún suceso. */
const anotarSucesos = () => {
  if (window.__sucesos) return window.__sucesos.splice(0);
  const lista = (window.__sucesos = []);
  const quien = (e) => (e?.getAttribute ? `${e.tagName.toLowerCase()} «${(e.getAttribute('aria-label') ?? (e.labels?.[0] ?? e).textContent ?? '').trim().slice(0, 32)}»` : String(e?.nodeName ?? e));
  for (const tipo of ['touchstart', 'touchend', 'mousedown', 'mouseup', 'click', 'focusin', 'focusout', 'change'])
    document.addEventListener(tipo, (e) => lista.push(`${Math.round(performance.now())} ${tipo} ${quien(e.target)} · foco en ${quien(document.activeElement)}`), true);
  return [];
};

// Lo que se rompe es `notaParaEnviar` (`comensal/orden/nota.ts`): el fin de la función, que devuelve la nota si tiene algo que se vea.
const SIN_NOTA = [/return ([\w$]+)\.test\(([\w$]+)\)\?\2:``\}/g, 'return``}', 1];
/**
 * T-4.124: qué mueve la hoja, visto desde la página: cada desplazamiento, cada foco, cada cambio del área visible y cuándo
 * salió «Pedir otra vez». Sólo mira. Devuelve y vacía lo anotado.
 */
const sondaDeLaHoja = () => {
  if (window.__hoja) return window.__hoja.splice(0);
  const lista = (window.__hoja = []);
  const quien = (e) => (e?.tagName ? `${e.tagName.toLowerCase()}${e.getAttribute('aria-label') ? `[${e.getAttribute('aria-label')}]` : e.tagName === 'BUTTON' ? `[${e.textContent.trim().slice(0, 24)}]` : ''}` : String(e?.nodeName ?? e));
  const pedirOtraVez = () => [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === 'Pedir otra vez');
  const anotar = (que) => {
    const hoja = document.querySelector('[role="dialog"]');
    if (!hoja) return;
    const caja = hoja.lastElementChild;
    const boton = pedirOtraVez();
    const donde = boton ? Math.round(boton.getBoundingClientRect().top - caja.getBoundingClientRect().top) : '-';
    lista.push(`${Math.round(performance.now())} ${que} · caja ${Math.round(caja.scrollTop)}/${caja.scrollHeight - caja.clientHeight} alto ${caja.clientHeight} · hoja ${Math.round(hoja.scrollTop)} · vv ${Math.round(visualViewport.height)} · teclado ${hoja.parentElement.dataset.teclado ?? '-'} · foco ${quien(document.activeElement)} · «Pedir otra vez» a ${donde}`);
  };
  const enLaHoja = (e) => Boolean(e?.closest?.('[role="dialog"]'));
  document.addEventListener('scroll', (e) => enLaHoja(e.target) && anotar(`desplazó ${quien(e.target)}`), true);
  visualViewport.addEventListener('resize', () => anotar('cambió el área visible'));
  document.addEventListener('focusin', (e) => enLaHoja(e.target) && anotar('tomó el foco'), true);
  document.addEventListener('focusout', (e) => enLaHoja(e.target) && anotar('perdió el foco'), true);
  for (const [tipo, nombre] of [[HTMLElement.prototype, 'focus'], [Element.prototype, 'scrollIntoView']]) {
    const deSiempre = tipo[nombre];
    tipo[nombre] = function (...args) {
      if (!enLaHoja(this)) return deSiempre.apply(this, args);
      anotar(`antes de ${nombre}(${quien(this)})`);
      deSiempre.apply(this, args);
      anotar(`después de ${nombre}`);
    };
  }
  let habia = Boolean(pedirOtraVez());
  new MutationObserver(() => {
    const hay = Boolean(pedirOtraVez());
    if (hay !== habia) anotar(hay ? 'salió «Pedir otra vez»' : 'se fue «Pedir otra vez»');
    habia = hay;
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
  anotar('empieza');
  return [];
};

/** Hasta dónde llega la hoja, si sigue acomodada para el teclado y si «Pedir otra vez» se ve sin deslizar. Sólo mira. */
const dondeQuedoLaHoja = () => {
  const hoja = document.querySelector('[role="dialog"]');
  const boton = [...hoja.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Pedir otra vez');
  const r = boton?.getBoundingClientRect();
  const caja = hoja.lastElementChild;
  return {
    desplazada: Math.round(caja.scrollTop),
    cabe: caja.scrollHeight - caja.clientHeight,
    teclado: hoja.parentElement.dataset.teclado ?? null,
    abajo: Math.round(hoja.getBoundingClientRect().bottom),
    pagina: innerHeight,
    visible: Math.round(visualViewport.height),
    pedirOtraVezALaVista: Boolean(r && boton.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))),
  };
};

const { frente, servidor, apagar } = await levantar({ dist: process.env.ROTO === '1' ? distRoto([SIN_NOTA]) : undefined });
let telefono;
const resultados = [];
const tropiezos = [];
let toques;
/** Lo que le llegó a la página en cada «Pedir otra vez»: una vez, el toque no hizo nada y la ronda siguiente no empezó. */
const alPedirOtraVez = [];
/** Los que no contaron a la primera, o contaron sin cerrar la hoja. */
const sinEfecto = [];
const vaivenes = [];
let aparte = null;
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);

/**
 * Al confirmar con el teclado abierto la hoja puede quedarse abajo, con «Pedir otra vez» detrás de su título, y `tocar`
 * mide contra la pantalla, no contra la hoja: primero se sube hasta verlo, como haría una persona.
 */
const pedirOtraVez = async () => {
  await telefono.mirar(() => void [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === 'Pedir otra vez')?.scrollIntoView({ block: 'center' }));
  await esperar(600);
  const toques = await tocarUnirme(telefono, { boton: 'Pedir otra vez' });
  const cerro = await esperarA(() => telefono.mirar(() => !document.querySelector('[role="dialog"]')), { plazo: 6000 });
  alPedirOtraVez.push(toques);
  if (toques.length > 1 || !cerro) sinEfecto.push({ vez: alPedirOtraVez.length, cerro, toques });
  if (!cerro) decir(`    (tocado «Pedir otra vez», la hoja NO se cerró) ${JSON.stringify(toques)}`);
};

try {
  const mesero = await comun.PersonalDeGuion.entrar(servidor);
  const mesa = servidor.mesas()[0];
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));

  await paso('escanear la mesa', () => escanear(telefono, `${frente.carta}/m/${mesa.codigo}`, mesa.numero));
  await foto('menu');
  // Con el QR del mesero y no con las cifras: aquí se prueba el teclado de la nota (el de las cifras, en `mesa.mjs`).
  toques = await paso('unirse con el QR que enseña el mesero', async () => unirseConElQr(telefono, `${frente.carta}${(await mesero.darEntrada(mesa.numero)).rutaLlave}`));
  await foto('en-la-mesa');

  const ultima = () => Number(servidor.sql('select coalesce(max(secuencia), 0) from comanda'));
  const unaRonda = async (ronda) => {
    const anterior = ultima();
    const cierra = ronda % 2 === 0;
    const nota = `sin cebolla ${'abcdefghijklmnopqrstuvwxyz'[ronda - 1]}`;
    decir(`▶ Ronda ${ronda}: ${cierra ? 'cierra el teclado y confirma (control)' : 'confirma sin cerrar el teclado'}`);
    await paso('agregar un platillo', async () => {
      await telefono.tocar({ boton: `Ver ${PLATILLO}` });
      await telefono.tocar({ empieza: 'Agregar a mi orden' });
      await telefono.textoEnLaPagina('Agregado a tu orden');
      await telefono.tocar({ boton: 'Volver al menú' });
    });
    const antes = frente.peticiones.length;
    await paso('abrir «Mi orden» y tocar la nota', async () => {
      await telefono.tocar({ empieza: 'Mi orden' });
      await esperar(800);
      await telefono.mirar(anotarSucesos);
      await telefono.mirar(sondaDeLaHoja);
      await telefono.tocar({ campo: 'Nota para la cocina' });
      await esperarA(() => telefono.tecladoALaVista(), { plazo: 5000 });
    });
    await paso(`escribir «${nota}»`, () => telefono.teclear(nota));
    const escrito = await telefono.mirar(() => document.activeElement?.value ?? null);
    await foto(`ronda${ronda}-escrita`);
    if (cierra) {
      await paso('cerrar el teclado', async () => {
        await telefono.cerrarTeclado();
        await esperar(600);
      });
    }
    const tecladoAlTocar = await telefono.tecladoALaVista();
    const deslices = await paso('tocar «Confirmar mi orden»', () => telefono.tocar({ boton: 'Confirmar mi orden' }));
    await paso('la ronda salió', () => telefono.buscar({ boton: 'Pedir otra vez' }));
    // La pantalla de un Android simulado va atrasada respecto a la página: se espera antes de la foto, y se anota dónde quedó la hoja.
    await esperar(1500);
    const hoja = await telefono.mirar(dondeQuedoLaHoja);
    decir(`    la hoja, ya enviada: ${JSON.stringify(hoja)}`);
    const traza = await telefono.mirar(sondaDeLaHoja);
    for (const t of traza) decir(`      ☐ ${t}`);
    decir(`  ${hoja.pedirOtraVezALaVista ? '✓' : '✗'} «Pedir otra vez» ${hoja.pedirOtraVezALaVista ? 'queda' : 'NO queda'} a la vista al salir la ronda`);
    await foto(`ronda${ronda}-confirmada`);
    const sucesos = await telefono.mirar(anotarSucesos);
    const mandado = frente.peticiones
      .slice(antes)
      .filter((p) => p.ruta.includes('/orden/'))
      .map((p) => `${p.metodo} ${p.ruta.replace(/[0-9a-f-]{36}/g, '<id>')} ${p.cuerpo ?? ''} → ${p.estado}`);
    const enLaBase = servidor.sql(
      `select coalesce(string_agg(i.notas, ' / '), '') from comanda c join comanda_orden co on co.comanda_id = c.id join item_orden i on i.orden_id = co.orden_id where c.secuencia = ${anterior + 1}`,
    );
    const piso = (await mesero.http.pedir('GET', '/comandas')).datos;
    // El teclado del teléfono pone mayúscula al empezar: lo que cuenta es que sea la misma nota.
    const vista = JSON.stringify(piso).toLowerCase().includes(nota);
    const llego = enLaBase.toLowerCase().includes(nota) && vista;
    resultados.push({ ronda, cierra, nota, escrito, tecladoAlTocar, enLaBase, laVeElMesero: vista, llego, deslices, hoja, traza, sucesos, mandado });
    decir(`  ${llego ? '✓' : '✗'} se escribió «${escrito}»; en la comanda: «${enLaBase || '(sin nota)'}»; el mesero ${vista ? 'la ve' : 'NO la ve'}; teclado al tocar: ${tecladoAlTocar ? 'abierto' : 'cerrado'}`);
    for (const s of sucesos) decir(`      ${s}`);
    for (const m of mandado) decir(`      ⇢ ${m}`);
    await paso('pedir otra vez', pedirOtraVez);
  };
  const NOTA_CORTA = 'sal';
  const CAMPO = { campo: 'Nota para la cocina' };
  const esElPatch = (p) => p.metodo === 'PATCH' && p.ruta.includes('/orden/');
  const CONFIRMAR = { boton: 'Confirmar mi orden' };
  const unVaiven = async (vez) => {
    const anterior = ultima();
    // Las dos formas de hacerlo: confirmar al final, o confirmar y corregir la nota antes de que salga.
    const confirmaPrimero = vez % 2 === 0;
    decir(`▶ Vaivén ${vez}: escribe «${NOTA_CORTA}», ${confirmaPrimero ? 'confirma, la borra y la vuelve a escribir' : 'la borra, la vuelve a escribir y confirma'}, en un mismo viaje`);
    await telefono.tocar({ boton: `Ver ${PLATILLO}` });
    await telefono.tocar({ empieza: 'Agregar a mi orden' });
    await telefono.textoEnLaPagina('Agregado a tu orden');
    await telefono.tocar({ boton: 'Volver al menú' });
    await telefono.tocar({ empieza: 'Mi orden' });
    await esperar(1000);
    const donde = await telefono.aprenderElCampo(CAMPO, NOTA_CORTA, CONFIRMAR);
    const letras = [...NOTA_CORTA];
    const borrarla = letras.map(() => 'borrar');
    const enElCampoDice = () => telefono.mirar(() => document.querySelector('[role="dialog"] input[data-nota]')?.value ?? null);
    // Primero sin prisa: que tocando así se escriba y se borre de verdad.
    await telefono.deCorrido(donde, ['campo', ...letras]);
    const escribio = await enElCampoDice();
    await telefono.deCorrido(donde, [...borrarla, 'guardar']);
    const borro = await enElCampoDice();
    decir(`    de corrido: escrita, el campo dice «${escribio}»; borrada, «${borro}»`);
    if (escribio?.toLowerCase() !== NOTA_CORTA || borro !== '') {
      await foto(`vaiven${vez}-mal-aprendido`);
      throw new Error(`de corrido no se escribe bien: decía «${escribio}» y, borrada, «${borro}»`);
    }
    const antes = frente.peticiones.length;
    const suyas = () => frente.peticiones.slice(antes).filter((p) => p.ruta.includes('/orden/'));
    const soltar = frente.retener(esElPatch);
    let viaje = null;
    let enElCampo = null;
    try {
      await telefono.deCorrido(donde, ['campo', ...letras, 'guardar', ...(confirmaPrimero ? ['boton'] : []), 'campo', ...borrarla, 'guardar', 'campo', ...letras]);
      enElCampo = await enElCampoDice();
      if (!confirmaPrimero) await telefono.tocar(CONFIRMAR);
      await esperar(1000);
    } finally {
      const primera = suyas().find(esElPatch);
      viaje = primera ? Date.now() - primera.t : null;
      soltar();
    }
    // La página se rinde a los 15 s: si el guion tardó más, no fue un solo viaje y esta vuelta no dice nada.
    const sirve = viaje !== null && viaje < 14_500 && enElCampo?.toLowerCase() === NOTA_CORTA;
    const salio = await telefono.buscar({ boton: 'Pedir otra vez' }, { plazo: 20_000 }).then(() => true, () => false);
    await foto(`vaiven${vez}`);
    const enLaBase = servidor.sql(`select coalesce(string_agg(i.notas, ' / '), '') from comanda c join comanda_orden co on co.comanda_id = c.id join item_orden i on i.orden_id = co.orden_id where c.secuencia = ${anterior + 1}`);
    const vista = JSON.stringify((await mesero.http.pedir('GET', '/comandas')).datos).toLowerCase().includes(NOTA_CORTA);
    const mandado = suyas().map((p) => `${p.metodo} ${p.ruta.replace(/[0-9a-f-]{36}/g, '<id>')} ${p.cuerpo ?? ''} → ${p.estado}`);
    const llego = salio && enLaBase.toLowerCase() === NOTA_CORTA && vista;
    vaivenes.push({ vez, confirmaPrimero, sirve, viaje, enElCampo, salio, enLaBase, laVeElMesero: vista, llego, mandado });
    decir(`  ${!sirve ? '–' : llego ? '✓' : '✗'} el campo decía «${enElCampo}»; en la comanda: «${enLaBase || '(sin nota)'}»; el viaje duró ${viaje} ms${sirve ? '' : ' (no cuenta: no fue un solo viaje, o no se escribió bien)'}`);
    for (const m of mandado) decir(`      ⇢ ${m}`);
    await pedirOtraVez();
  };
  /** Si el campo se vuelve de sólo lectura con el teclado abierto (lo preguntó la maestra): se mira y se dice, sin juzgarlo. */
  const soloLectura = async () => {
    await telefono.tocar({ boton: `Ver ${PLATILLO}` });
    await telefono.tocar({ empieza: 'Agregar a mi orden' });
    await telefono.tocar({ boton: 'Volver al menú' });
    await telefono.tocar({ empieza: 'Mi orden' });
    await esperar(800);
    await telefono.tocar({ campo: 'Nota para la cocina' });
    await telefono.teclear('uno');
    const mirada = async (que) => {
      const teclado = await telefono.tecladoALaVista();
      const pudo = teclado && (await telefono.teclear('x').then(() => true, () => false));
      await esperar(400);
      const campo = await telefono.mirar(() => ({ valor: document.activeElement?.value ?? null, enElCampo: document.activeElement?.tagName === 'INPUT' || document.activeElement?.tagName === 'TEXTAREA' }));
      const visto = { que, teclado, seTocoLaX: pudo, ...campo };
      decir(`    ${que}: teclado ${teclado ? 'abierto' : 'cerrado'}; foco ${campo.enElCampo ? 'en el campo' : 'fuera'}; al tocar la x, dice «${campo.valor}»`);
      return visto;
    };
    const cambiar = (valor) => telefono.mirar((v) => void (document.activeElement.readOnly = v), valor);
    const vistas = [await mirada('se puede escribir')];
    await cambiar(true);
    await esperar(1200);
    vistas.push(await mirada('de sólo lectura'));
    await foto('solo-lectura');
    await cambiar(false);
    await esperar(1200);
    vistas.push(await mirada('otra vez se puede'));
    return vistas;
  };
  // Un tropiezo del guion en una ronda (una máquina ahogada) no tira las demás: se anota y se vuelve a abrir la mesa.
  for (let ronda = 1; ronda <= vueltas * 2 && tropiezos.length < 3; ronda += 1) {
    try {
      await unaRonda(ronda);
    } catch (error) {
      tropiezos.push({ ronda, error: error.message });
      decir(`  ⚠ la ronda ${ronda} se quedó a medias: ${error.message}`);
      await foto(`ronda${ronda}-tropiezo`).catch(() => undefined);
      await telefono.abrir(`${frente.carta}/m/${mesa.codigo}/menu`);
      await telefono.buscar({ boton: `Ver ${PLATILLO}` }, { plazo: 90_000 });
    }
  }
  for (let vez = 1; vez <= VAIVENES; vez += 1)
    try {
      await unVaiven(vez);
    } catch (error) {
      decir(`  ⚠ el vaivén ${vez} se quedó a medias: ${error.message}`);
      if (vez >= 3 && !vaivenes.length) break; // no es mala suerte: el guion no sabe escribir ahí
      await foto(`vaiven${vez}-tropiezo`).catch(() => undefined);
      await telefono.abrir(`${frente.carta}/m/${mesa.codigo}/menu`);
      await telefono.buscar({ boton: `Ver ${PLATILLO}` }, { plazo: 90_000 });
    }
  if (vueltas && process.env.ROTO !== '1') aparte = await paso('aparte: el campo, de sólo lectura con el teclado abierto', soloLectura).catch((e) => e.message);
} catch (error) {
  if (telefono?.fuente) writeFileSync(join(SALIDA, 'fallo.xml'), comun.limpio(await telefono.fuente().catch(() => '')));
  decir(error.stack);
} finally {
  writeFileSync(join(SALIDA, 'nota.json'), comun.limpio(JSON.stringify({ telefono: EN_IPHONE ? 'iPhone' : 'Android', producto: PRODUCTO, resultados, vaivenes, tropiezos, toques, alPedirOtraVez, sinEfecto, soloLectura: aparte, pasos }, null, 1)));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}

const de = (cierra) => resultados.filter((r) => r.cierra === cierra);
const cuenta = (lista) => `${lista.filter((r) => r.llego).length} de ${lista.length}`;
if (vueltas) decir(`\nCerrando antes el teclado (control): llegan ${cuenta(de(true))}.\nSin cerrarlo: llegan ${cuenta(de(false))}.`);
const valen = vaivenes.filter((v) => v.sirve);
if (VAIVENES) decir(`Escrita, borrada y vuelta a escribir en un viaje: llega ${valen.filter((v) => v.llego).length} de ${valen.length} (${VAIVENES - valen.length} no contaron).`);
const fuera = resultados.filter((r) => !r.hoja.pedirOtraVezALaVista).map((r) => r.ronda);
if (vueltas) decir(`Al salir la ronda, «Pedir otra vez» fuera de la vista: ${fuera.length} de ${resultados.length}${fuera.length ? ` (rondas ${fuera.join(', ')})` : ''}.`);
process.exit(!(toques?.length > 1) && !sinEfecto.length && !fuera.length && resultados.length === vueltas * 2 && resultados.every((r) => r.llego) && (!VAIVENES || (valen.length > 0 && valen.every((v) => v.llego))) ? 0 : 1);
