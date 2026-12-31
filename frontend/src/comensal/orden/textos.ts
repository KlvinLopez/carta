import type { ComandaDeSesion } from "./servicioOrden";
import type { AvisoOrden, FalloDeLlamada } from "./useOrden";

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

/** «A», «B» y «C». Un navegador sin `Intl.ListFormat` los separa con comas: el aviso sale igual. */
function enLista(partes: string[]): string {
  try {
    return new Intl.ListFormat("es-MX", { type: "conjunction" }).format(partes);
  } catch {
    return partes.join(", ");
  }
}

/** Sin nombres (el teléfono no tiene esos renglones) se dice sin nombrarlos. */
export function textoFueraDelMenu(nombres: string[]): string {
  if (nombres.length === 0) return "Un platillo de tu orden ya no está disponible. Quítalo o cámbialo por otro y confirma de nuevo.";
  const cuales = enLista(nombres.map((n) => `«${n}»`));
  return nombres.length === 1
    ? `${cuales} ya no está disponible. Quítalo de tu orden o cámbialo por otro y confirma de nuevo.`
    : `${cuales} ya no están disponibles. Quítalos de tu orden o cámbialos por otros y confirma de nuevo.`;
}

/** Las notas escritas que no llegaron a tiempo (AC-10.6): puede ser una alergia, así que se manda decirlo en persona. */
export function textoDeNotasPerdidas(nombres: string[]): string {
  const cuales = enLista([...new Set(nombres)]);
  return nombres.length === 1
    ? `La última nota de ${cuales} no se guardó. Dísela a tu mesero.`
    : `Las últimas notas de ${cuales} no se guardaron. Díselas a tu mesero.`;
}

export function textoDeAviso(a: AvisoOrden): string {
  switch (a.tipo) {
    case "sin_conexion":
      return "Sin conexión. Tu orden está guardada en este teléfono; inténtalo de nuevo cuando vuelva la red.";
    case "limite":
      return "Vamos un poco rápido. Espera unos segundos e inténtalo de nuevo.";
    case "bloqueada":
      return "Tu orden ya no se puede cambiar.";
    case "cuenta_cerrada":
      return "La cuenta de la mesa ya se cerró: no se pueden pedir más platillos.";
    case "no_disponible":
      return "Ese platillo ya no está disponible hoy.";
    case "fuera_del_menu":
      return textoFueraDelMenu([...new Set(a.renglones.map((r) => r.nombre))]);
    case "credencial":
      return "Tu lugar en la mesa venció. Vuelve a escanear el código de la mesa.";
    case "tope_de_piezas":
      return "Para un pedido así, habla con tu mesero.";
    case "con_platillos":
      return "Tu orden ya tiene platillos: confírmala o quita lo que agregaste.";
    case "no_al_dia":
      return "Tu orden no estaba al día. Revísala antes de confirmar.";
    case "sin_saber":
      return "No sabemos si tu último cambio quedó. Inténtalo de nuevo en un momento.";
    case "vacia":
      return "Agrega al menos un platillo antes de confirmar tu orden.";
    case "precio":
      return (
        a.cambios
          .map(
            (c) =>
              `${c.nombre} cambió de ${pesos(c.antes)} a ${pesos(c.ahora)}.`,
          )
          .join(" ") +
        (a.confirmada
          ? " Tu orden se confirmó con el precio nuevo."
          : " Revisa tu orden antes de confirmar.")
      );
    default:
      return "No pudimos completar la acción. Inténtalo de nuevo.";
  }
}


/** La llamada que no salió, dicha donde no hay orden de por medio (la hoja de la cuenta). */
export function textoDeFalloDeLlamada(f: FalloDeLlamada): string {
  switch (f) {
    case "sin_conexion":
      return "Sin conexión. No pudimos avisar al mesero; inténtalo cuando vuelva la red.";
    case "limite":
      return "Vamos un poco rápido. Espera unos segundos e inténtalo de nuevo.";
    case "credencial":
      return "Tu lugar en la mesa venció. Vuelve a escanear el código de la mesa.";
    default:
      return "No pudimos avisar al mesero. Inténtalo de nuevo.";
  }
}
