/**
 * El teléfono de una corrida: el iPhone simulado (`UDID`) o el Android del emulador (T-4.100). Los dos entienden lo mismo
 * (`abrir`, `tocar({ boton | empieza | campo })`, `teclear`, `mirar`, `captura`…), así que un guion sirve para los dos.
 */
import { Android } from './android.mjs';
import { decir } from './entorno.mjs';
import { Iphone } from './ios.mjs';
import { PUERTO_FRENTE } from './frente.mjs';
import { confiarEn } from './simulador.mjs';

export const EN_IPHONE = Boolean(process.env.UDID);

/** Con el navegador abierto y confiando en el certificado de la corrida. */
export async function abrirTelefono(frente, { udid = process.env.UDID, ...opciones } = {}) {
  if (udid) {
    confiarEn(udid, frente.raiz);
    return Iphone.abrir({ udid, wda: process.env.WDA, ...opciones });
  }
  const android = await Android.conectar();
  await android.adb('reverse', `tcp:${PUERTO_FRENTE}`, `tcp:${PUERTO_FRENTE}`);
  decir(`  Chrome ${await android.prepararChrome({ opciones: frente.opciones })}`);
  return android;
}

/** Corre un paso, dice cuánto tardó y, si falla, deja la foto de lo que se veía. */
export function pasosDe(telefono, carpeta) {
  const pasos = [];
  let n = 0;
  const foto = (nombre) => telefono().captura(carpeta, `${String((n += 1)).padStart(2, '0')}-${nombre}`);
  async function paso(nombre, hacer) {
    const en = Date.now();
    try {
      const valor = await hacer();
      pasos.push({ nombre, ms: Date.now() - en });
      decir(`  · ${nombre} (${((Date.now() - en) / 1000).toFixed(1)} s)`);
      return valor;
    } catch (error) {
      decir(`  ✗ ${nombre}: ${error.message}`);
      await telefono()?.captura(carpeta, 'fallo').catch(() => undefined);
      throw error;
    }
  }
  return { paso, foto, pasos };
}
