import type { ComandaDeSesion } from "./servicioOrden";

/** La última ronda de la mesa y cómo se le dice al comensal (AC-29.2): enviada → en preparación → servida. */
export function etiquetaDeComanda(estado: ComandaDeSesion["estado"]): string {
  return {
    abierta: "Enviada al mesero",
    atendida: "En preparación",
    servida: "Servida",
    cancelada: "Cancelada",
  }[estado];
}

const MXN = new Intl.NumberFormat("es-MX", {
  style: "currency",
  currency: "MXN",
});
export const pesos = (n: number): string => MXN.format(n);
