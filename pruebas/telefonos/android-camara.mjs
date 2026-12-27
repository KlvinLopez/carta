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
let carteles = 0;
/** Cambia lo que está colgado en el cuarto, por la consola del emulador. */
const colgar = async (texto) => {
  // Cada cartel en su archivo: con el mismo nombre, el emulador sigue enseñando el que ya había cargado.
  const dijo = (await telefono.adb('emu', 'virtualscene-image', 'wall', pintarQr(texto, join(SALIDA, `cartel-${(carteles += 1)}.png`)))).trim();
  if (/^KO/m.test(dijo)) throw new Error(`El emulador no cambió el cartel: ${dijo}`);
};
/** Lo que la cámara tiene delante, leído aparte de Carta: sin esto, «no se escribió nada» también saldría con la cámara apagada. */
const enLaCamara = () =>
  telefono.mirar(async () => {
    const video = document.querySelector('video');
    if (!video?.videoWidth) return null;
    return (await new BarcodeDetector({ formats: ['qr_code'] }).detect(video)).map((q) => q.rawValue);
  });
const campo = () => telefono.mirar(() => [...document.querySelectorAll('input')].find((i) => /Código del aparato/.test(i.labels?.[0]?.textContent ?? ''))?.value ?? null);
/** Toca «Escanear» y no sigue hasta que la cámara abre: una vez el toque cayó en el campo del nombre y se esperó a una cámara apagada. */
const abrirLaCamara = async () => {
  for (let toque = 1; ; toque += 1) {
    await telefono.tocar({ boton: 'Escanear el QR con la cámara' });
    if (await esperarA(async () => (await telefono.mirar(() => document.querySelector('video')?.hidden === false)) || Boolean(await campo()), { plazo: 8000, paso: 200 })) return;
    if (toque === 3) throw new Error('La cámara no abrió con tres toques.');
    decir(`    (el toque ${toque} en «Escanear» no abrió la cámara: se toca otra vez)`);
    await telefono.mirar(() => document.activeElement?.blur()); // si cayó en un campo, se guarda el teclado
    await esperar(1000);
  }
};

/** Lo que hizo el sistema (instalador, Play Store, qué procesos murieron y cómo), sin nada de lo que dice la página. */
const DEL_SISTEMA = /Finsky|PackageInstaller|PackageManager|Zygote|AndroidRuntime|lowmemorykiller|lmkd|Chimera|Dynamite|TransparencyService|am_(proc_died|proc_start|kill|crash|anr|mem_factor)|ActivityManager: (Process |Killing |Force )|VM exiting|Fatal signal|com\.google\.android\.gms\] reported/;

try {
  telefono = await paso('Chrome abierto', () => abrirTelefono(frente));
  // De serie el registro da la vuelta en segundos y lo de hace un minuto ya no está.
  await telefono.orden('logcat -G 16M');
  await paso('la dueña entra a su panel', () => entrarAlPanel(telefono, frente));
  const lector = await telefono.mirar(async () => (typeof BarcodeDetector === 'function' ? BarcodeDetector.getSupportedFormats() : null));
  comprobar('este Chrome trae lector de QR', Array.isArray(lector) && lector.includes('qr_code'), JSON.stringify(lector));
  await paso('Personal → Autorizar un aparato', async () => {
    await telefono.abrir(`${frente.panel}/admin/personal`);
    await telefono.tocar({ boton: 'Autorizar un aparato' }, { plazo: 40_000 });
    await telefono.buscar({ boton: 'Escanear el QR con la cámara' });
  });

  const deMesa = `${frente.carta}/m/${servidor.mesas()[0].codigo}`;
  let visto = null;
  await paso('el control: colgado el QR de una mesa', async () => {
    await colgar(deMesa);
    await telefono.tocar({ boton: 'Escanear el QR con la cámara' });
    for (let vez = 0; vez < 3; vez += 1) {
      const permitir = await telefono.verEnPantalla((n) => /^(Permitir|Allow|Mientras se usa la app|While using the app|Permitir mientras visitas el sitio|Allow while visiting the site)$/i.test(n.texto) && !/WebView/.test(n.clase), { plazo: vez ? 4000 : 15_000, que: 'el permiso de la cámara' }).catch(() => null);
      if (!permitir) break;
      if (vez === 0) await foto('permiso');
      await telefono.tocarEn((permitir.x1 + permitir.x2) / 2, (permitir.y1 + permitir.y2) / 2);
      await esperar(1000);
    }
    // La primera vez, los servicios de Google bajan su lector cuando quieren (106 s una vez; dos veces, más de 140).
    const en = Date.now();
    let error = null;
    await esperarA(async () => (visto = await enLaCamara().catch((e) => ((error = e.message), null)))?.includes(deMesa), { plazo: 480_000, paso: 1000 });
    decir(`    el lector de Google tardó ${((Date.now() - en) / 1000).toFixed(1)} s en leer lo primero${error ? ` (antes dijo: ${error.slice(0, 160)})` : ''}`);
    if (!visto?.length) writeFileSync(join(SALIDA, 'lector.log'), (await telefono.orden('logcat -d -v time')).split('\n').filter((l) => /barcode|vision|mlkit|dynamite/i.test(l)).slice(-400).join('\n'));
    await esperar(3000);
  });
  await foto('control-qr-de-mesa');
  comprobar('la cámara está encendida y tiene delante el QR de una mesa', Boolean(visto?.includes(deMesa)), visto === null ? 'sin imagen' : `${visto.length} QR a la vista`);
  const conOtro = await campo();
  comprobar('y con ése Carta no escribe nada', conOtro === '', `el campo dice «${conOtro}»`);

  const tiempos = [];
  for (let v = 1; v <= VUELTAS; v += 1) {
    const aparato = await comun.pedir(`${servidor.origen}/api/v1/op/aparatos/codigo`, { metodo: 'POST', puerto: servidor.puerto, cabeceras: { 'Content-Type': 'application/json' }, cuerpo: JSON.stringify({ slug: comun.SLUG }) });
    if (!aparato.datos?.codigo) throw new Error(`El servidor no dio otro código: HTTP ${aparato.estado}`);
    const codigo = secreto(aparato.datos.codigo, 'codigo-de-aparato');
    const nombre = `Tableta ${v}`;
    await paso(`leer con la cámara el código del aparato ${v} y autorizarlo`, async () => {
      if (await telefono.hay({ boton: 'Escanear el QR con la cámara' })) await abrirLaCamara();
      await colgar(codigo);
      const en = Date.now();
      const leido = await esperarA(async () => ((await campo()) ?? '').replace('-', '') === codigo.replace('-', ''), { plazo: 20_000, paso: 200 });
      tiempos.push(leido ? Date.now() - en : null);
      if (v === 1) await foto('leido');
      if (!leido) throw new Error('La cámara no leyó el código en 20 segundos.');
      await telefono.tocar({ campo: 'Nombre del aparato' });
      await telefono.teclear(nombre);
      await telefono.cerrarTeclado();
      await telefono.tocar({ boton: 'Autorizar aparato' });
      if (!(await esperarA(() => servidor.sql(`select count(*) from aparato_personal where nombre = '${nombre}' and activo`) === '1', { plazo: 10_000 }))) throw new Error('El aparato no quedó autorizado.');
    });
    if (v < VUELTAS) await telefono.tocar({ boton: 'Autorizar un aparato' }, { plazo: 40_000 });
  }
  comprobar(`la cámara leyó el código y el aparato quedó autorizado, ${VUELTAS} de ${VUELTAS} veces`, tiempos.every((t) => t !== null), tiempos.map((t) => (t === null ? 'no' : `${(t / 1000).toFixed(1)} s`)).join(' · '));
} catch (error) {
  comprobar('el guion llegó al final', false, error.message);
  decir(error.stack);
} finally {
  // También cuando sale bien: sin el de una corrida verde no se puede saber si lo que se ve en una roja es la causa.
  const registro = await telefono?.orden('logcat -b main,system,events,crash -d -v threadtime').catch((e) => e.message);
  if (registro) writeFileSync(join(SALIDA, 'registro-sistema.txt'), registro.split('\n').filter((l) => DEL_SISTEMA.test(l) && !/chromium|cr_|dat=|https?:/.test(l)).join('\n'));
  writeFileSync(join(SALIDA, 'camara-resultados.json'), JSON.stringify({ resultados, pasos }, null, 1));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}
const mal = resultados.filter((r) => !r.bien);
decir(`\n${resultados.length - mal.length} de ${resultados.length} comprobaciones bien.`);
process.exit(mal.length ? 1 : 0);
