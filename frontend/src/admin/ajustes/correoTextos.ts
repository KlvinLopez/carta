import type { Correo } from './servicio';

/** Lo que dice Ajustes debajo del correo: los textos de la Spec 007 §2, tal cual. `no_sirve` ya lo dice el campo. */
export const TEXTOS_CORREO: Record<Correo['estado'], string> = {
  de_la_cuenta: 'Comprobado. Es el correo con el que entras.',
  falta: 'Falta comprobarlo. Por ahí no llega nada.',
  esperando: 'Te mandamos un correo. Ábrelo y toca "Sí, avísenme aquí". Mientras, por ahí no llega nada.',
  comprobado: 'Comprobado.',
  rechazado: 'Quien recibe en ese correo dijo que no es para él. Escribe otro.',
  vacio: 'Sin correo no hay respaldo si tu teléfono está apagado.',
  no_sirve: 'Por ese correo no llega ningún aviso.',
  // Ningún texto de la spec cubre no saber si salió.
  sin_saber: 'No sabemos si el correo salió. Búscalo también en spam; si no está, toca "Mandar otra vez".',
};
/** Lo mismo cuando ya no se puede mandar otro: sin nombrar un botón que no está. */
export const SIN_SABER_Y_SIN_BOTON = 'No sabemos si el correo salió. Búscalo también en spam.';
export const CUENTA_SIN_COMPROBAR = 'Para comprobar otro correo, entra con Google o con el enlace que te mandamos por correo.';
export const YA_NO_CABEN = 'Hoy ya no podemos mandar otro. Con el correo con el que entras no hace falta.';
/** El vacío con el correo apagado (B31): no promete un respaldo que hoy no sale. */
export const VACIO_SIN_CORREO = 'Por ahora no mandamos correos: si tu teléfono está apagado, no te llega el aviso.';
export const SIN_CORREO = 'Por ahora no podemos mandar correos. Con el correo con el que entras no hace falta.';

const MINUTO_MS = 60_000;

/** «Puedes pedir otro mañana a las 9:12.»: AC-45.7. Hacia arriba: a esa hora ya se puede. */
export function desdeCuando(desde: Date, ahora: Date): string {
  const hora = new Date(Math.ceil(desde.getTime() / MINUTO_MS) * MINUTO_MS);
  const dias = Math.round((new Date(hora).setHours(0, 0, 0, 0) - new Date(ahora).setHours(0, 0, 0, 0)) / 86_400_000);
  const dia = dias <= 0 ? 'hoy' : dias === 1 ? 'mañana' : `el ${hora.toLocaleDateString('es-MX', { weekday: 'long' })}`;
  const h = hora.getHours();
  return `Puedes pedir otro ${dia} a ${h === 1 ? 'la' : 'las'} ${h}:${String(hora.getMinutes()).padStart(2, '0')}.`;
}
