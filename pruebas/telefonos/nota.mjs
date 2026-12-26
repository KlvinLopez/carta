#!/usr/bin/env node
/**
 * La nota para la cocina (T-4.100; AC-10.6, tarjeta B46): escribirla con el teclado en pantalla y tocar «Confirmar mi
 * orden» **sin cerrarlo**. ¿Llega a la comanda que lee el mesero? En Safari de iOS (`UDID=…`) o en Chrome de Android.
 *
 * Una persona sola en la mesa pide varias rondas. En las impares cierra el teclado antes de confirmar y en las pares no:
 * las primeras son el control de que el guion sabe ver una nota que sí llega. Lo que cuenta es lo que ve el mesero
 * (`GET /op/comandas`) y lo que guardó la base, no lo que se ve en el teléfono.
 *
 * Sale con 1 si alguna nota no llegó.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, esperarA, levantar, PRODUCTO, SALIDA } from './entorno.mjs';
import { abrirTelefono, EN_IPHONE, escanear, pasosDe } from './telefono.mjs';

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

const { frente, servidor, apagar } = await levantar();
let telefono;
const resultados = [];
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);

try {
  const mesero = await comun.PersonalDeGuion.entrar(servidor);
  const mesa = servidor.mesas()[0];
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));

  await paso('escanear la mesa', () => escanear(telefono, `${frente.carta}/m/${mesa.codigo}`, mesa.numero));
  await foto('menu');
  await paso('unirse con las seis cifras, en el teclado', async () => {
    await telefono.tocar({ boton: `Unirme a la mesa ${mesa.numero}` });
    await esperar(1500);
    const { cifras } = await mesero.darEntrada(mesa.numero);
    if (!(await telefono.tecladoALaVista())) {
      decir('    (el teclado no salió solo: se toca el campo)');
      await telefono.tocar({ campo: 'seis cifras' });
      await esperarA(() => telefono.tecladoALaVista(), { plazo: 5000 });
    }
    await foto('cifras');
    await telefono.teclear(cifras);
    await telefono.tocar({ boton: 'Entrar a la mesa' });
    await telefono.buscar({ empieza: 'Mi mesa' });
  });
  await foto('en-la-mesa');

  for (let ronda = 1; ronda <= vueltas * 2; ronda += 1) {
    const cierra = ronda % 2 === 1;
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
      `select coalesce(i.notas, '') from comanda c join comanda_orden co on co.comanda_id = c.id join item_orden i on i.orden_id = co.orden_id where c.secuencia = ${ronda}`,
    );
    const piso = (await mesero.http.pedir('GET', '/comandas')).datos;
    // El teclado del teléfono pone mayúscula al empezar: lo que cuenta es que sea la misma nota.
    const vista = JSON.stringify(piso).toLowerCase().includes(nota);
    const llego = enLaBase.toLowerCase() === nota && vista;
    resultados.push({ ronda, cierra, nota, escrito, tecladoAlTocar, enLaBase, laVeElMesero: vista, llego, deslices, sucesos, mandado });
    decir(`  ${llego ? '✓' : '✗'} se escribió «${escrito}»; en la comanda: «${enLaBase || '(sin nota)'}»; el mesero ${vista ? 'la ve' : 'NO la ve'}; teclado al tocar: ${tecladoAlTocar ? 'abierto' : 'cerrado'}`);
    for (const s of sucesos) decir(`      ${s}`);
    for (const m of mandado) decir(`      ⇢ ${m}`);
    await paso('pedir otra vez', () => telefono.tocar({ boton: 'Pedir otra vez' }));
  }
} catch (error) {
  if (telefono?.fuente) writeFileSync(join(SALIDA, 'fallo.xml'), comun.limpio(await telefono.fuente().catch(() => '')));
  decir(error.stack);
} finally {
  writeFileSync(join(SALIDA, 'nota.json'), comun.limpio(JSON.stringify({ telefono: EN_IPHONE ? 'iPhone' : 'Android', producto: PRODUCTO, resultados, pasos }, null, 1)));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}

const de = (cierra) => resultados.filter((r) => r.cierra === cierra);
const cuenta = (lista) => `${lista.filter((r) => r.llego).length} de ${lista.length}`;
decir(`\nCerrando antes el teclado (control): llegan ${cuenta(de(true))}.`);
decir(`Sin cerrarlo: llegan ${cuenta(de(false))}.`);
process.exit(resultados.length === vueltas * 2 && resultados.every((r) => r.llego) ? 0 : 1);
