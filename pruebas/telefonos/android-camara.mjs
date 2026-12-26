#!/usr/bin/env node
/**
 * La cámara de Android lee el QR del aparato (T-4.100; P11 prueba 4, AC-43.20). El aparato del mesero enseña su código en
 * Chromium de la máquina; ese QR se cuelga en el cuarto que ve la cámara del emulador, y la dueña, en su panel dentro del
 * Android, toca «Escanear el QR con la cámara». Tiene que llenarse el código, y con él queda autorizado el aparato.
 *
 * Control: con otro QR colgado (el de una mesa, que es una dirección), el campo se queda vacío.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, esperarA, levantar, SALIDA, secreto } from './entorno.mjs';
import { entrarAlPanel } from './duena.mjs';
import { pintarQr } from './qr.mjs';
import { abrirTelefono, pasosDe } from './telefono.mjs';

const VUELTAS = Number(process.env.VUELTAS ?? '5');
const { frente, servidor, apagar } = await levantar({ duena: true });
let telefono;
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);
const resultados = [];
const comprobar = (nombre, bien, detalle = '') => {
  resultados.push({ nombre, bien, detalle });
  decir(`  ${bien ? '✓' : '✗'} ${nombre}${detalle ? `: ${detalle}` : ''}`);
};
const cartel = join(SALIDA, 'cartel.png');
/** Cambia lo que está colgado en el cuarto, por la consola del emulador. */
const colgar = async (texto) => decir(`    cartel: ${(await telefono.adb('emu', 'virtualscene-image', 'cartel', pintarQr(texto, cartel))).trim()}`);
const campo = () => telefono.mirar(() => [...document.querySelectorAll('input')].find((i) => /Código del aparato/.test(i.labels?.[0]?.textContent ?? ''))?.value ?? null);

try {
  telefono = await paso('Chrome abierto', () => abrirTelefono(frente));
  await paso('la dueña entra a su panel', () => entrarAlPanel(telefono, frente));
  const lector = await telefono.mirar(async () => (typeof BarcodeDetector === 'function' ? BarcodeDetector.getSupportedFormats() : null));
  comprobar('este Chrome trae lector de QR', Array.isArray(lector) && lector.includes('qr_code'), JSON.stringify(lector));
  await paso('Personal → Autorizar un aparato', async () => {
    await telefono.abrir(`${frente.panel}/admin/personal`);
    await telefono.tocar({ boton: 'Autorizar un aparato' }, { plazo: 40_000 });
    await telefono.buscar({ boton: 'Escanear el QR con la cámara' });
  });

  await paso('el control: colgado el QR de una mesa', async () => {
    await colgar(`${frente.carta}/m/${servidor.mesas()[0].codigo}`);
    await telefono.tocar({ boton: 'Escanear el QR con la cámara' });
    for (let vez = 0; vez < 3; vez += 1) {
      const permitir = await telefono.verEnPantalla((n) => /^(Permitir|Allow|Mientras se usa la app|While using the app)$/i.test(n.texto) && !/WebView/.test(n.clase), { plazo: vez ? 4000 : 15_000, que: 'el permiso de la cámara' }).catch(() => null);
      if (!permitir) break;
      await telefono.tocarEn((permitir.x1 + permitir.x2) / 2, (permitir.y1 + permitir.y2) / 2);
      await esperar(1000);
    }
    await esperar(8000);
  });
  await foto('control-qr-de-mesa');
  const conOtro = await campo();
  comprobar('con el QR de una mesa delante no se escribe nada', conOtro === '', `el campo dice «${conOtro}»`);
  comprobar('y la cámara está encendida', await telefono.hay({ boton: 'Apagar la cámara' }));

  const tiempos = [];
  for (let v = 1; v <= VUELTAS; v += 1) {
    const aparato = await comun.pedir(`${servidor.origen}/api/v1/op/aparatos/codigo`, { metodo: 'POST', puerto: servidor.puerto, cabeceras: { 'Content-Type': 'application/json' }, cuerpo: JSON.stringify({ slug: comun.SLUG }) });
    const codigo = secreto(aparato.datos.codigo, 'codigo-de-aparato');
    await paso(`colgar el QR del aparato ${v} y esperar a que se lea`, async () => {
      if (await telefono.hay({ boton: 'Escanear el QR con la cámara' })) await telefono.tocar({ boton: 'Escanear el QR con la cámara' });
      await colgar(codigo);
      const en = Date.now();
      const leido = await esperarA(async () => ((await campo()) ?? '').replace('-', '') === codigo.replace('-', ''), { plazo: 20_000, paso: 200 });
      tiempos.push(leido ? Date.now() - en : null);
      if (v === 1) await foto('leido');
    });
    await telefono.abrir(`${frente.panel}/admin/personal?v=${v}`);
    await telefono.tocar({ boton: 'Autorizar un aparato' }, { plazo: 40_000 });
  }
  comprobar(`la cámara leyó el código ${VUELTAS} de ${VUELTAS} veces`, tiempos.every((t) => t !== null), tiempos.map((t) => (t === null ? 'no' : `${(t / 1000).toFixed(1)} s`)).join(' · '));
} catch (error) {
  comprobar('el guion llegó al final', false, error.message);
  decir(error.stack);
} finally {
  writeFileSync(join(SALIDA, 'camara-resultados.json'), JSON.stringify({ resultados, pasos }, null, 1));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}
const mal = resultados.filter((r) => !r.bien);
decir(`\n${resultados.length - mal.length} de ${resultados.length} comprobaciones bien.`);
process.exit(mal.length ? 1 : 0);
