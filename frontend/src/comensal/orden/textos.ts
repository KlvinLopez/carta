import type { ComandaDeSesion } from "./servicioOrden";
import type { AvisoOrden, FalloDeLlamada } from "./useOrden";

/**
 * La respuesta no llegó y la acción pudo quedar hecha: se dice que no se sabe, y que repetirla no la manda dos veces. Cierto
 * por su `Idempotency-Key`, comprobado contra la base (`test_confirmar_una_vez_carreras.py`, `test_llamar_mesero.py`).
 */
const SIN_SABER: Record<"confirmar" | "no_voy" | "llamar", { sinRed: string; conRed: string }> = {
  confirmar: {
    sinRed: "Sin conexión: no sabemos si tu orden quedó confirmada. Confírmala otra vez cuando vuelva la red; no se manda dos veces.",
    conRed: "No sabemos si tu orden quedó confirmada. Confírmala otra vez; no se manda dos veces.",
  },
  no_voy: {
    sinRed: "Sin conexión: no sabemos si quedó tu «No voy a pedir». Tócalo otra vez cuando vuelva la red; cuenta una sola vez.",
    conRed: "No sabemos si quedó tu «No voy a pedir». Tócalo otra vez; cuenta una sola vez.",
  },
  llamar: {
    sinRed: "Sin conexión: no sabemos si tu mesero recibió el aviso. Llámalo otra vez cuando vuelva la red; no le llega dos veces.",
    conRed: "No sabemos si tu mesero recibió el aviso. Llámalo otra vez; no le llega dos veces.",
  },
};

/** Se había hecho, y al leer la mesa ya no (se deshizo en otra pestaña): hace falta otro toque para que la ronda no lo espere. */
const DESHECHA: Record<"confirmar" | "no_voy", string> = {
  confirmar: "Tu confirmación se deshizo. Confirma tu orden otra vez.",
  no_voy: "Tu «No voy a pedir» se deshizo. Tócalo otra vez.",
};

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
export function enLista(partes: string[]): string {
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

function textoDeLoQueNoEsta(nombres: string[], conNota: boolean): string {
  const cuales = enLista(nombres.map((n) => `«${n}»`));
  if (nombres.length === 1) return `${cuales} ya no está en tu orden${conNota ? ", y la nota que escribiste no se guardó" : ""}.`;
  return `${cuales} ya no están en tu orden${conNota ? ", y las notas que escribiste no se guardaron" : ""}.`;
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
    case "no_al_dia":
      return "Tu orden no estaba al día. Revísala antes de confirmar.";
    case "con_nota":
      return "Ese platillo lleva una nota. Quítalo desde «Mi mesa».";
    case "sin_saber_numero":
      return "No sabemos si tu cambio quedó. El número se corrige en cuanto leamos tu orden.";
    case "tope_de_piezas":
      return "Para un pedido así, habla con tu mesero.";
    case "con_platillos":
      return "Tu orden ya tiene platillos: confírmala o quita lo que agregaste.";
    case "vacia":
      return "Agrega al menos un platillo antes de confirmar tu orden.";
    case "sin_saber":
      return SIN_SABER[a.que][a.sinRed ? "sinRed" : "conRed"];
    case "deshecha":
      return DESHECHA[a.que];
    case "ya_no_esta":
      return textoDeLoQueNoEsta([...new Set(a.renglones.map((r) => r.nombre))], a.conNota);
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


/** La llamada que no salió, o que no se sabe si salió, dicha donde no hay orden de por medio (la hoja de la cuenta). */
export function textoDeFalloDeLlamada(f: FalloDeLlamada): string {
  switch (f) {
    case "sin_red":
      return SIN_SABER.llamar.sinRed;
    case "sin_saber":
      return SIN_SABER.llamar.conRed;
    case "limite":
      return "Vamos un poco rápido. Espera unos segundos e inténtalo de nuevo.";
    case "credencial":
      return "Tu lugar en la mesa venció. Vuelve a escanear el código de la mesa.";
    default:
      return "No pudimos avisar al mesero. Inténtalo de nuevo.";
  }
}
