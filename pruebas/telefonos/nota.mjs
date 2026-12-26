#!/usr/bin/env node
/**
 * La nota para la cocina, en Safari de iOS (T-4.100; AC-10.6, tarjeta B46): escribirla con el teclado en pantalla y tocar
 * «Confirmar mi orden» **sin cerrarlo**. ¿Llega a la comanda que lee el mesero?
 *
 *   APPIUM=http://127.0.0.1:4723 UDID=… node pruebas/telefonos/nota.mjs
 *
 * Una persona sola en la mesa pide varias rondas. En las impares cierra el teclado antes de confirmar y en las pares no:
 * las primeras son el control de que el guion sabe ver una nota que sí llega. Lo que cuenta es lo que ve el mesero
 * (`GET /op/comandas`) y lo que guardó la base, no lo que se ve en el teléfono.
 *
 * Sale con 1 si alguna nota no llegó.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, levantar, PRODUCTO, SALIDA } from './entorno.mjs';
import { boton, botonQueEmpieza, Iphone, textoQueDice } from './ios.mjs';
import { confiarEn } from './simulador.mjs';

const { UDID: udid, WDA: wda, VUELTAS = '5' } = process.env;
if (!udid) throw new Error('Falta UDID, el simulador ya encendido.');
const vueltas = Number(VUELTAS);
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
let iphone;
const resultados = [];
const pasos = [];
let n = 0;
async function paso(nombre, hacer) {
  const en = Date.now();
  try {
    const valor = await hacer();
    pasos.push({ nombre, ms: Date.now() - en });
    decir(`  · ${nombre} (${((Date.now() - en) / 1000).toFixed(1)} s)`);
    return valor;
  } catch (error) {
    decir(`  ✗ ${nombre}: ${error.message}`);
    if (iphone) {
      await iphone.sesion.captura(SALIDA, 'fallo').catch(() => undefined);
      writeFileSync(join(SALIDA, 'fallo.xml'), comun.limpio(await iphone.sesion.fuente().catch(() => '')));
    }
    throw error;
  }
}
const foto = (nombre) => iphone.sesion.captura(SALIDA, `${String((n += 1)).padStart(2, '0')}-${nombre}`);

try {
  confiarEn(udid, frente.raiz);
  const mesero = await comun.PersonalDeGuion.entrar(servidor);
  const mesa = servidor.mesas()[0];
  iphone = await paso('Safari abierto', () => Iphone.abrir({ udid, wda }));

  await paso('escanear la mesa', async () => {
    await iphone.abrir(`${frente.carta}/m/${mesa.codigo}`);
    await iphone.buscar(boton(`Unirme a la mesa ${mesa.numero}`), { plazo: 60_000 });
  });
  await foto('menu');
  await paso('unirse con las seis cifras, en el teclado', async () => {
    await iphone.tocar(boton(`Unirme a la mesa ${mesa.numero}`));
    await esperar(1500);
    const { cifras } = await mesero.darEntrada(mesa.numero);
    if ((await iphone.alturaDelTeclado()) === null) {
      decir('    (el teclado no salió solo: se toca el campo)');
      await iphone.tocar('type == "XCUIElementTypeTextField" AND label CONTAINS "seis cifras"');
    }
    await foto('cifras');
    await iphone.teclear(cifras);
    await iphone.tocar(boton('Entrar a la mesa'));
    await iphone.buscar(botonQueEmpieza('Mi mesa'), { plazo: 30_000 });
  });
  await foto('en-la-mesa');

  for (let ronda = 1; ronda <= vueltas * 2; ronda += 1) {
    const cierra = ronda % 2 === 1;
    const nota = `sin cebolla ${'abcdefghijklmnopqrstuvwxyz'[ronda - 1]}`;
    decir(`▶ Ronda ${ronda}: ${cierra ? 'cierra el teclado y confirma (control)' : 'confirma sin cerrar el teclado'}`);
    await paso('agregar un platillo', async () => {
      await iphone.tocar(boton(`Ver ${PLATILLO}`));
      await iphone.tocar(botonQueEmpieza('Agregar a mi orden'));
      await iphone.buscar(textoQueDice('Agregado a tu orden'));
      await iphone.tocar(boton('Volver al menú'));
    });
    const antes = frente.peticiones.length;
    await paso('abrir «Mi orden» y tocar la nota', async () => {
      await iphone.tocar(botonQueEmpieza('Mi orden'));
      await esperar(800);
      await iphone.sesion.mirar(anotarSucesos);
      await iphone.tocar('type == "XCUIElementTypeTextField" AND label CONTAINS "Nota para la cocina"');
    });
    await paso(`escribir «${nota}»`, () => iphone.teclear(nota));
    const escrito = await iphone.sesion.mirar(() => document.activeElement?.value ?? null);
    await foto(`ronda${ronda}-escrita`);
    if (cierra) {
      await paso('cerrar el teclado', async () => {
        await iphone.tocar('type == "XCUIElementTypeButton" AND (name == "Done" OR label IN {"Done", "OK", "Listo", "Aceptar", "listo"})', { plazo: 6000 });
        await esperar(600);
      });
    }
    const deslices = await paso('tocar «Confirmar mi orden»', () => iphone.tocar(boton('Confirmar mi orden')));
    await paso('la ronda salió', () => iphone.buscar(boton('Pedir otra vez'), { plazo: 20_000 }));
    await foto(`ronda${ronda}-confirmada`);
    const sucesos = await iphone.sesion.mirar(anotarSucesos);
    const mandado = frente.peticiones
      .slice(antes)
      .filter((p) => p.ruta.includes('/orden/'))
      .map((p) => `${p.metodo} ${p.ruta.replace(/[0-9a-f-]{36}/g, '<id>')} ${p.cuerpo ?? ''} → ${p.estado}`);
    const enLaBase = servidor.sql(
      `select coalesce(i.notas, '') from comanda c join comanda_orden co on co.comanda_id = c.id join item_orden i on i.orden_id = co.orden_id where c.secuencia = ${ronda}`,
    );
    const piso = (await mesero.http.pedir('GET', '/comandas')).datos;
    const vista = JSON.stringify(piso).includes(nota);
    const llego = enLaBase === nota && vista;
    resultados.push({ ronda, cierra, nota, escrito, enLaBase, laVeElMesero: vista, llego, deslices, sucesos, mandado });
    decir(`  ${llego ? '✓' : '✗'} se escribió «${escrito}»; en la comanda: «${enLaBase || '(sin nota)'}»; el mesero ${vista ? 'la ve' : 'NO la ve'}`);
    for (const s of sucesos) decir(`      ${s}`);
    for (const m of mandado) decir(`      ⇢ ${m}`);
    await paso('pedir otra vez', () => iphone.tocar(boton('Pedir otra vez')));
  }
} finally {
  writeFileSync(join(SALIDA, 'nota.json'), comun.limpio(JSON.stringify({ producto: PRODUCTO, resultados, pasos }, null, 1)));
  await iphone?.sesion.cerrar().catch(() => undefined);
  await apagar();
}

const de = (cierra) => resultados.filter((r) => r.cierra === cierra);
const cuenta = (lista) => `${lista.filter((r) => r.llego).length} de ${lista.length}`;
decir(`\nCerrando antes el teclado (control): llegan ${cuenta(de(true))}.`);
decir(`Sin cerrarlo: llegan ${cuenta(de(false))}.`);
process.exit(resultados.length === vueltas * 2 && resultados.every((r) => r.llego) ? 0 : 1);
