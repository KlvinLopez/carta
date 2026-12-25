/** Lo que dice Ajustes → Avisos (Spec 007 §2, con los dos umbrales de B31). */
import type { Telefono } from '../../avisos/servicio';
import { ErrorApi } from '../../compartido/http';
import type { Correo } from './servicio';

export const COMO_AVISAMOS =
  'Si una comanda lleva 10 minutos sin atender, avisamos a tu personal. Si pasa de 25 minutos, a ti (a los 10 si nadie del personal lo recibe).';

export const advertenciaDelCodigo = (restaurante: string) =>
  `Escríbelo sólo si tienes ese iPhone en la mano. Quien lo tenga verá los avisos de ${restaurante}, y puede callarlos. Carta nunca te manda un código.`;

export const CLASE: Record<Telefono['clase'], string> = { android: 'Android', iphone: 'iPhone' };

const cuando = (iso: string) =>
  new Date(iso).toLocaleString('es-MX', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export function comoEsta(t: Telefono): string {
  switch (t.estado) {
    case 'conectado':
      return t.conectado_en ? `Conectado el ${cuando(t.conectado_en)}.` : 'Conectado.';
    case 'ya_no_recibe':
      return 'Ya no recibe avisos. Actívalo otra vez en ese teléfono.';
    case 'espera_numero':
      return 'Falta escribir el número que le llegó.';
    case 'espera_confirmacion':
      return 'Falta que confirme. Todavía no recibe avisos.';
  }
}

/** Por dónde le llega lo que este teléfono no le va a decir (AC-45.11). `conOtro`: tiene otro teléfono conectado. */
export function porDondeTeAvisamos(correo: Correo | null, conOtro = false): string {
  const hayCorreo = correo?.puede_mandar && (correo.estado === 'comprobado' || correo.estado === 'de_la_cuenta') && correo.correo;
  if (hayCorreo) return `Te escribiremos a ${correo.correo}.`;
  if (conOtro) return 'Tu otro teléfono conectado sí te avisa.';
  return correo ? 'Por ahora no tienes otra forma de recibirlos aquí: conecta otro teléfono.' : '';
}

/**
 * El servidor no hizo nada: se puede decir «no». Lo demás (sin red, sin plazo, 408 o un 5xx) es duda: quizá sí quedó y
 * nunca se dice que no.
 */
export function esRechazo(fallo: unknown): fallo is ErrorApi {
  if (!(fallo instanceof ErrorApi)) return false;
  return fallo.codigo === 'AVISOS_NO_DISPONIBLES' || (fallo.estado >= 400 && fallo.estado < 500 && fallo.estado !== 408);
}
