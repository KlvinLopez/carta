import { ErrorApi, ESTADO_SIN_RED } from '../compartido/http';

const MXN = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
export const dinero = (valor: number) => MXN.format(Number.isFinite(valor) ? valor : 0);

/** Qué le decimos al personal cuando una acción falla (nunca el mensaje técnico del servidor). */
export function textoDeFallo(error: unknown): string {
  if (error instanceof ErrorApi) {
    if (error.estado === ESTADO_SIN_RED) return 'Sin conexión. La acción no se aplicó: inténtalo de nuevo al volver la red.';
    if (error.estado === 409) return 'Esto cambió mientras lo veías. Ya lo actualizamos: revísalo e inténtalo otra vez.';
    if (error.estado === 404) return 'Esto ya no existe o ya no es tuyo. Ya lo actualizamos.';
    if (error.estado === 429) return 'Demasiadas acciones seguidas. Espera un momento.';
  }
  return 'No pudimos hacerlo. Inténtalo de nuevo en un momento.';
}

export const MOTIVO_FIN: Record<string, string> = {
  persona_inactiva: 'Tu cuenta se dio de baja. Pide ayuda al dueño.',
  sesion_revocada: 'Tu PIN o tu rol cambió. Entra de nuevo.',
  restaurante_inactivo: 'Este restaurante no está activo.',
  acceso_revocado: 'Ya no tienes acceso a este restaurante.',
};
