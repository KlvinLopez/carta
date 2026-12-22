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
  sesion_revocada: 'Tu sesión terminó. Escribe tu PIN otra vez.',
  restaurante_inactivo: 'Este restaurante no está activo.',
  acceso_revocado: 'Ya no tienes acceso a este restaurante.',
};

/** Centavos del contrato (`CuentaComensal`) a pesos para pintar. */
export const pesos = (centavos: number) => dinero(centavos / 100);

/** Doble toque o dos teléfonos a la vez: ya está hecho, se recarga la mesa y no se asusta a nadie. */
const YA_HECHO = new Set(['SIN_ORDENES_CONFIRMADAS', 'COMENSAL_FUERA_DE_LA_MESA']);

/** Los 409 de `ciclo.py`, `correcciones.py` y `llaves.py` que explican por qué no se pudo: su mensaje se muestra tal cual. */
const CON_MENSAJE_DEL_SERVIDOR = new Set([
  'COCINA_YA_EMPEZO',
  'ITEM_SIN_COMANDA',
  'PAGO_YA_VALIDADO',
  // El total que enseñaba la hoja ya no es el de la cuenta (AC-29.16): la hoja se queda abierta y pide tocar de nuevo.
  'TOTAL_CAMBIADO',
  'CUENTA_CERRADA',
  'CUENTA_ABIERTA',
  'CARGOS_POR_CANCELAR',
  'CARGOS_VALIDADOS',
  'CARGOS_SIN_PAGAR',
  'SIN_CARGOS',
  'DESTINO_NO_DISPONIBLE',
  'MESA_CON_PENDIENTES',
  'PENDIENTES_SIN_CONFIRMAR',
  'MESA_PAGADA',
  // «Dar entrada» con la cuenta cerrada o pagada (AC-42.18): el servidor dice qué cerrar primero.
  'CERRAR_PRIMERO',
]);

export type FalloDeAccion =
  | { tipo: 'ya_hecho'; texto: string }
  | { tipo: 'recargar'; texto: string }
  | { tipo: 'error'; texto: string };

/**
 * Qué hacer con el fallo de una acción sobre la mesa. Los 409 del ciclo y de las correcciones llevan el mensaje del
 * servidor y se muestran **tal cual**; la sesión ya no vigente y el 404 recargan la mesa y avisan.
 */
export function clasificarFallo(error: unknown): FalloDeAccion {
  if (error instanceof ErrorApi) {
    // El aparato dejó de valer: la app ya vuelve al aviso del aparato; mientras tanto, nada de «inténtalo otra vez».
    if (error.estado === 403 && error.codigo === 'APARATO_NO_AUTORIZADO') return { tipo: 'error', texto: 'Este aparato ya no está autorizado.' };
    if (error.estado === 409 && YA_HECHO.has(error.codigo)) return { tipo: 'ya_hecho', texto: 'Ya estaba hecho. Actualizamos la mesa.' };
    if ((error.estado === 409 && error.codigo === 'SESION_NO_VIGENTE') || error.estado === 404) {
      return { tipo: 'recargar', texto: 'Esta mesa cambió mientras la veías. Ya la actualizamos.' };
    }
    if (error.estado === 409 && CON_MENSAJE_DEL_SERVIDOR.has(error.codigo) && error.message) return { tipo: 'error', texto: error.message };
  }
  return { tipo: 'error', texto: textoDeFallo(error) };
}
