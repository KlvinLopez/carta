// Lo que el worker de avisos le dice a una ventana ya abierta. Un worker no puede mover una ventana que no controla
// (el panel queda fuera de su alcance, y así debe ser), así que se lo pide.

/** Para el panel: «abre esta pantalla de este restaurante». El panel decide si puede (AC-45.20). */
export interface AbrirEnElPanel {
  tipo: 'carta-abrir';
  pantalla: 'pedidos' | 'ajustes' | null;
  restauranteId: string | null;
}

/** Para la página de avisos: hay algo nuevo que leer. */
export const HAY_AVISO = 'carta-hay-aviso';

/** El parámetro con el que el panel recibe el restaurante de un aviso cuando no había ventana abierta. */
export const PARAMETRO_DEL_AVISO = 'aviso';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const esUuid = (valor: unknown): valor is string => typeof valor === 'string' && UUID.test(valor);

export function esAbrirEnElPanel(dato: unknown): dato is AbrirEnElPanel {
  if (typeof dato !== 'object' || dato === null) return false;
  const { tipo, pantalla, restauranteId } = dato as Record<string, unknown>;
  return tipo === 'carta-abrir' && (pantalla === 'pedidos' || pantalla === 'ajustes' || pantalla === null) && (restauranteId === null || esUuid(restauranteId));
}
