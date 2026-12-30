/** Lo que se dice cuando una acción de la cuenta no se hizo, por su motivo (`useCuenta`). */
export const MENSAJES: Record<string, string> = {
  rango: 'El total de tu cuenta pasa del máximo permitido. Baja la propina e inténtalo de nuevo.',
  pago_validado: 'El personal ya validó tu pago: la propina quedó como estaba.',
  cuenta_abierta: 'Tu cuenta todavía no está cerrada.',
  cuenta_en_la_mesa: 'Antes de cerrar la tuya, alguien tiene que pagar la cuenta que quedó en la mesa.',
  sin_conexion: 'Sin conexión. Tu cuenta sigue como estaba; inténtalo de nuevo cuando vuelva la red.',
  limite: 'Vamos un poco rápido. Espera unos segundos e inténtalo de nuevo.',
  credencial: 'Tu lugar en la mesa venció. Vuelve a escanear el código de la mesa.',
  generico: 'No pudimos completar la acción. Inténtalo de nuevo.',
};

/** Con un pago sin saber, o cerrada y sin leer, no se puede decir que «tu cuenta sigue como estaba». */
export const SIN_CONEXION_EN_DUDA = 'Sin conexión. Revisa tu red e inténtalo otra vez.';
