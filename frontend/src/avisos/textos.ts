/** Lo que dicen igual el panel, la página de avisos y la app del personal (Spec 007 §2 y §15). */
import { nombreDelNavegador } from './navegador';

export const NO_TE_VA_A_AVISAR = 'Este teléfono no te va a avisar.';
export const YA_NO_RECIBE = 'Este teléfono ya no recibe avisos.';
export const CAMBIALO_EN_LOS_AJUSTES =
  'Para cambiarlo, abre los ajustes del teléfono, busca las notificaciones de Carta (o del navegador) y permítelas.';
export const NO_SE_PUDO_ACTIVAR = 'Por ahora no se pueden activar avisos.';
export const SIN_CONFIRMACION = 'No nos llegó la confirmación. Prueba otra vez.';

/** No se pudo quitar y sigue recibiendo: se dice en la pantalla de acceso y en el panel de quien entra después (AC-45.21). */
export const SIN_QUITAR_AL_SALIR = 'Cerraste sesión, pero no pudimos quitar los avisos de este teléfono: puede que siga recibiéndolos.';
export const SIN_QUITAR_DE_OTRA_CUENTA = 'Este teléfono puede seguir recibiendo los avisos de otra cuenta: no pudimos quitarlos.';

/**
 * Los dos renglones de la batería (AC-45.38, B50): con la pantalla apagada, Android sólo deja salir avisos de rato en rato.
 * Carta no puede cambiar ese ajuste ni saber si está puesto, así que sólo lo dice.
 *
 * En cualquier Android, **también una tableta** (la de la barra), por eso no pregunta `aparato()`, que pide «Mobile».
 * Límite: una tableta que pide la versión de computadora no se anuncia como Android, y ahí no salen.
 */
export function renglonesDeBateria(agente: string = navigator.userAgent): string[] {
  if (!/Android/.test(agente)) return [];
  return [
    `Para que te avise antes con la pantalla apagada: Ajustes → Aplicaciones → ${nombreDelNavegador(agente)} → Batería → Sin restricciones. Cada marca lo llama a su manera.`,
    'Si no lo cambias, un aviso puede tardar un cuarto de hora. Conectado al cargador no pasa.',
  ];
}
