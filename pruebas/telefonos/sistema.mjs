/**
 * Lo que hizo el sistema de Android durante una prueba (T-4.111): instalaciones, qué procesos murieron y con qué motivo, y
 * memoria. El registro de un fallo no alcanzaba ni decía quién había cerrado Chrome, y sin el de una corrida verde no hay
 * con qué comparar. Se guarda también cuando sale bien. Nada de lo que dice la página, y el flujo lo pasa por `limpiar.mjs`.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { decir } from './entorno.mjs';

const DEL_SISTEMA =
  /PackageManager: (Update system package|installation completed)|Force stopping \S+ appid=\d+ user=-?\d+: (installPackageLI|pkg removed)|am_(kill|proc_died|crash|anr|mem_factor)|ActivityManager: (Process .*has died|Killing )|Zygote *: Process \d+ exited|Process *: Sending signal|lowmemorykiller|lmkd|forcing restart|FATAL EXCEPTION|Fatal signal|VM exiting|am_proc_start: .*com\.android\.chrome/;
const BUFERES = ['events', 'system', 'main', 'crash'];
/** Lo que escribe la página o Chrome por su cuenta. Se mira la etiqueta: Android nombra a las pestañas `…:org.chromium…`. */
const DE_LA_PAGINA = / (chromium|cr_\w+) *:|dat=|https?:/;

/** De serie el registro da la vuelta en segundos y lo de hace un minuto ya no está. */
export const agrandarRegistro = (telefono) => telefono.orden(`logcat -b ${BUFERES} -G 8M`).catch(() => undefined);

/** En `registro-sistema.txt`, por búfer: se ve de dónde sale cada línea. */
export async function guardarRegistro(telefono, carpeta) {
  const partes = [];
  for (const bufer of BUFERES) {
    partes.push(`== búfer ${bufer}`);
    try {
      const todo = await telefono.orden(`logcat -b ${bufer} -d -v threadtime`);
      partes.push(...todo.split('\n').filter((l) => DEL_SISTEMA.test(l) && !DE_LA_PAGINA.test(l)));
    } catch (error) {
      partes.push(`(no se pudo leer este búfer: ${error.message.split('\n')[0]})`);
    }
  }
  writeFileSync(join(carpeta, 'registro-sistema.txt'), `${partes.join('\n')}\n`);
}

const dondeEstaGoogle = (telefono) => telefono.orden('pm path com.google.android.gms').then((t) => t.split('\n')[0].trim());

/** Se llama al empezar; lo que devuelve dice al final si Play Store cambió los servicios de Google entre tanto. */
export async function vigilarGoogle(telefono) {
  const antes = await dondeEstaGoogle(telefono);
  return async () => {
    const ahora = await dondeEstaGoogle(telefono).catch(() => null);
    if (!ahora) {
      decir('  ! No se pudo mirar si Play Store cambió los servicios de Google: el teléfono no contestó.');
      return null;
    }
    const cambio = ahora !== antes;
    decir(cambio ? '  ! Play Store actualizó los servicios de Google a media prueba: si algo falló, es lo primero que mirar.' : 'Los servicios de Google no cambiaron durante la prueba.');
    return cambio;
  };
}
