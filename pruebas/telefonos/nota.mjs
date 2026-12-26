#!/usr/bin/env node
/**
 * La nota para la cocina (T-4.100; AC-10.6, tarjeta B46): escribirla con el teclado en pantalla y tocar «Confirmar mi
 * orden» **sin cerrarlo**. ¿Llega a la comanda que lee el mesero? En Safari de iOS (`UDID=…`) o en Chrome de Android.
 *
 * Una persona sola en la mesa pide varias rondas. En las pares cierra el teclado antes de confirmar y en las impares no:
 * las que lo cierran son el control de que el guion sabe ver una nota que sí llega. Lo que cuenta es lo que ve el mesero
 * (`GET /op/comandas`) y lo que guardó la base, no lo que se ve en el teléfono.
 *
 * `ROTO=1` es el control: Carta manda el cambio de la nota vacío, así que ninguna llega. Sale con 1 si alguna nota no llegó.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, esperarA, levantar, PRODUCTO, SALIDA } from './entorno.mjs';
import { distRoto } from './roto.mjs';
import { abrirTelefono, EN_IPHONE, escanear, pasosDe, unirseConElQr } from './telefono.mjs';

const vueltas = Number(process.env.VUELTAS ?? '5');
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

const { frente, servidor, apagar } = await levantar({ dist: process.env.ROTO === '1' ? distRoto([[/\{notas:\w+\.trim\(\)\}/g, '{}']]) : undefined });
let telefono;
const resultados = [];
const tropiezos = [];
let aparte = null;
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);

try {
  const mesero = await comun.PersonalDeGuion.entrar(servidor);
  const mesa = servidor.mesas()[0];
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));

  await paso('escanear la mesa', () => escanear(telefono, `${frente.carta}/m/${mesa.codigo}`, mesa.numero));
  await foto('menu');
  // Con el QR del mesero y no con las cifras: aquí se prueba el teclado de la nota (el de las cifras, en `mesa.mjs`).
  await paso('unirse con el QR que enseña el mesero', async () => unirseConElQr(telefono, `${frente.carta}${(await mesero.darEntrada(mesa.numero)).rutaLlave}`));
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
    resultados.push({ ronda, cierra, nota, escrito, tecladoAlTocar, enLaBase, laVeElMesero: vista, llego, deslices, sucesos, mandado });
    decir(`  ${llego ? '✓' : '✗'} se escribió «${escrito}»; en la comanda: «${enLaBase || '(sin nota)'}»; el mesero ${vista ? 'la ve' : 'NO la ve'}; teclado al tocar: ${tecladoAlTocar ? 'abierto' : 'cerrado'}`);
    for (const s of sucesos) decir(`      ${s}`);
    for (const m of mandado) decir(`      ⇢ ${m}`);
    await paso('pedir otra vez', () => telefono.tocar({ boton: 'Pedir otra vez' }));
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
  if (process.env.ROTO !== '1') aparte = await paso('aparte: el campo, de sólo lectura con el teclado abierto', soloLectura).catch((e) => e.message);
} catch (error) {
  if (telefono?.fuente) writeFileSync(join(SALIDA, 'fallo.xml'), comun.limpio(await telefono.fuente().catch(() => '')));
  decir(error.stack);
} finally {
  writeFileSync(join(SALIDA, 'nota.json'), comun.limpio(JSON.stringify({ telefono: EN_IPHONE ? 'iPhone' : 'Android', producto: PRODUCTO, resultados, tropiezos, soloLectura: aparte, pasos }, null, 1)));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}

const de = (cierra) => resultados.filter((r) => r.cierra === cierra);
const cuenta = (lista) => `${lista.filter((r) => r.llego).length} de ${lista.length}`;
decir(`\nCerrando antes el teclado (control): llegan ${cuenta(de(true))}.`);
decir(`Sin cerrarlo: llegan ${cuenta(de(false))}.`);
process.exit(resultados.length === vueltas * 2 && resultados.every((r) => r.llego) ? 0 : 1);
