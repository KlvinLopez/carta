/**
 * Lo que Ajustes recuerda fuera de la pantalla, sólo en memoria (T-4.63): es de quien lo escribió, y la sesión lo olvida
 * al salir o al entrar otra cuenta. Va aparte del gancho para que la sesión no lo traiga al primer trozo del panel.
 */
/** Lo que se mandó y no se sabe si quedó, por `restaurante/sección`. */
export const enDuda = new Map<string, unknown>();
/** Los `PATCH` de cada restaurante: cuántos han salido y cuántos van en camino. */
export const envios = new Map<string, { salidos: number; enCamino: number }>();
/** El restaurante como lo tiene el panel, por si contesta algo que mandó una pantalla que ya se fue. */
export const delPanel = new Map<string, unknown>();

export function olvidarLoQueEstaEnDuda(): void {
  enDuda.clear();
  envios.clear();
  delPanel.clear();
}
