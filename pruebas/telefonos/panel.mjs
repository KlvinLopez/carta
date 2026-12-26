#!/usr/bin/env node
/**
 * El panel del dueño en su propia dirección, en el teléfono (T-4.100; las seis pruebas de P11), en el iPhone simulado
 * (`UDID=…`) o en el Android: la dirección de antes lleva a la nueva, entrar con el enlace del correo, copiar la «Entrada
 * del personal», el aviso de que Safari no lee códigos (en el Android los lee: `android-camara.mjs`) y la comanda que
 * aparece sola en Pedidos.
 *
 * El acceso va contra el proveedor simulado de `frontend/scripts/frente.mjs`: que Google deje entrar en la dirección de
 * verdad depende de su configuración, y eso sólo se ve en staging.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, esperarA, levantar, SALIDA } from './entorno.mjs';
import { entrarAlPanel } from './duena.mjs';
import { distRoto } from './roto.mjs';
import { abrirTelefono, EN_IPHONE, pasosDe } from './telefono.mjs';
import { Vigia } from './vigia.mjs';

const ROTO = process.env.ROTO === '1';
const VUELTAS = Number(process.env.VUELTAS ?? '5');
const { frente, servidor, apagar } = await levantar({ duena: true, dist: ROTO ? distRoto(['/api/v1/admin/eventos/', 'estrena dirección']) : undefined });
let telefono;
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);
const resultados = [];
const comprobar = (nombre, bien, detalle = '') => {
  resultados.push({ nombre, bien, detalle });
  decir(`  ${bien ? '✓' : '✗'} ${nombre}${detalle ? `: ${detalle}` : ''}`);
};

try {
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));
  const vigia = new Vigia(telefono);

  await paso('1 · abrir la dirección de antes, la de la carta con /admin', async () => {
    await telefono.abrir(`${frente.carta}/admin`);
    await telefono.buscar({ campo: 'Tu correo' }, { plazo: 60_000 });
    await telefono.cerrarConsejo?.();
  });
  const donde = await telefono.mirar(() => location.href);
  comprobar('la dirección de antes lleva al panel en la suya', donde.startsWith(`${frente.panel}/admin`), donde);
  comprobar('y dice que tu panel estrena dirección', await telefono.hay({ texto: 'Tu panel estrena dirección' }));
  await foto('estrena');

  await paso('2 · entrar con el enlace del correo', () => entrarAlPanel(telefono, frente));
  comprobar('entró a su menú con el enlace del correo', true);
  await foto('menu-del-panel');

  await paso('3 · Ajustes → copiar «Entrada del personal»', async () => {
    await telefono.abrir(`${frente.panel}/admin/ajustes`);
    await telefono.tocar({ boton: 'Copiar entrada del personal' }, { plazo: 40_000 });
    await telefono.buscar({ empieza: 'Copiado' }, { plazo: 2500 }); // el botón lo dice 2.5 s
  });
  comprobar('el panel dice que se copió', true);
  await foto('copiado');
  if (EN_IPHONE) {
    const copiado = execFileSync('xcrun', ['simctl', 'pbpaste', process.env.UDID], { encoding: 'utf8', timeout: 20_000 });
    comprobar('lo copiado es la dirección de la carta', copiado.trim() === `${frente.carta}/staff/${comun.SLUG}`, copiado.trim());
  }

  if (EN_IPHONE) {
    await paso('4 · Personal → Autorizar un aparato → la cámara', async () => {
      await telefono.abrir(`${frente.panel}/admin/personal`);
      await telefono.tocar({ boton: 'Autorizar un aparato' }, { plazo: 40_000 });
      await telefono.buscar({ campo: 'Código del aparato' });
    });
    // Safari no trae lector de QR: Carta no ofrece el botón y lo dice de entrada.
    comprobar('Safari dice que no lee códigos con la cámara', await telefono.hay({ texto: 'no lee códigos con la cámara' }));
    comprobar('y no ofrece un botón que no serviría', !(await telefono.hay({ boton: 'Escanear el QR con la cámara' })));
    const { datos } = await comun.pedir(`${servidor.origen}/api/v1/op/aparatos/codigo`, { metodo: 'POST', puerto: servidor.puerto, cabeceras: { 'Content-Type': 'application/json' }, cuerpo: JSON.stringify({ slug: comun.SLUG }) });
    await paso('y deja escribirlo', async () => {
      await telefono.tocar({ campo: 'Código del aparato' });
      await esperarA(() => telefono.tecladoALaVista(), { plazo: 5000 });
      await telefono.teclear(comun.secreto(datos.codigo, 'codigo').replace('-', ''));
    });
    const escrito = await telefono.mirar(() => document.activeElement?.value ?? '');
    comprobar('el código se escribe con el teclado', escrito.replace('-', '') === datos.codigo.replace('-', ''));
    await foto('codigo-escrito');
  }

  decir('▶ 5 · Pedidos abierto en el panel mientras una mesa pide');
  await paso('abrir Pedidos', async () => {
    await telefono.abrir(`${frente.panel}/admin/pedidos`);
    await telefono.buscar({ empieza: 'Mesa 1, ' }, { plazo: 40_000 });
  });
  const mesero = await comun.PersonalDeGuion.entrar(servidor);
  const comensal = await comun.ComensalHttp.sentar(servidor, mesero, servidor.mesas()[0]);
  const platillo = servidor.sql(`select p.id from platillo p join restaurante r on r.id = p.restaurante_id where r.slug = '${comun.SLUG}' and p.nombre = 'Guacamole de la casa'`);
  await vigia.mirar();
  const tiempos = [];
  for (let v = 1; v <= VUELTAS; v += 1) {
    await comensal.agregar(platillo);
    const en = Date.now();
    await comensal.confirmar();
    tiempos.push(await vigia.tardo('Mesa 1, Comanda lista', en));
    if (v === 1) await foto('pedidos');
    for (const { id } of (await mesero.http.pedir('GET', '/comandas')).datos.comandas) await mesero.http.pedir('POST', `/comandas/${id}/servir`);
    await vigia.tardo('Mesa 1, Atendida', Date.now());
    await esperar(1000);
  }
  comprobar('la comanda aparece sola en Pedidos en 1 segundo o menos', tiempos.every((t) => t !== null && t <= 1000), tiempos.map((t) => (t === null ? 'no' : `${(t / 1000).toFixed(2)} s`)).join(' · '));
} catch (error) {
  comprobar('el guion llegó al final', false, error.message);
  decir(error.stack);
} finally {
  writeFileSync(join(SALIDA, 'panel.json'), comun.limpio(JSON.stringify({ telefono: EN_IPHONE ? 'iPhone' : 'Android', roto: ROTO, resultados, pasos }, null, 1)));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}
const mal = resultados.filter((r) => !r.bien);
decir(`\n${resultados.length - mal.length} de ${resultados.length} comprobaciones bien.`);
process.exit(mal.length ? 1 : 0);
