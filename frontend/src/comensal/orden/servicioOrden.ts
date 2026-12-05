import type { components } from "../../compartido/api";
import { crearPeticion, esObjetoJson, esTextoJson } from "../entrada/servicio";

export type MiOrden = components["schemas"]["MiOrden"];
export type ItemDeOrden = components["schemas"]["ItemDeOrden"];
export type LlamadaRespuesta = components["schemas"]["LlamadaRespuesta"];
export type ComandaDeSesion = components["schemas"]["ComandaDeSesion"];

export interface CambiosItem {
  cantidad?: number;
  notas?: string | null;
}

/** Lo que la orden del comensal necesita de `/api/v1/p` (la cookie viaja sola; el precio nunca sale del teléfono). */
export interface ServicioOrden {
  agregar(
    platilloId: string,
    cantidad: number,
    notas: string | null,
    signal?: AbortSignal,
  ): Promise<MiOrden>;
  cambiar(
    itemId: string,
    cambios: CambiosItem,
    signal?: AbortSignal,
  ): Promise<MiOrden>;
  quitar(itemId: string, signal?: AbortSignal): Promise<MiOrden>;
  /** `clave` es el `Idempotency-Key`: el mismo valor en cada reintento de la misma confirmación. */
  confirmar(clave: string, signal?: AbortSignal): Promise<MiOrden>;
  deshacer(signal?: AbortSignal): Promise<MiOrden>;
  llamarMesero(clave: string, signal?: AbortSignal): Promise<LlamadaRespuesta>;
}

export function esMiOrden(v: unknown): v is MiOrden {
  return (
    esObjetoJson(v) &&
    esTextoJson(v.id) &&
    esTextoJson(v.estado) &&
    typeof v.subtotal === "number" &&
    Array.isArray(v.items) &&
    v.items.every(
      (i) =>
        esObjetoJson(i) &&
        esTextoJson(i.id) &&
        esTextoJson(i.nombre) &&
        typeof i.cantidad === "number" &&
        typeof i.precio_unitario === "number" &&
        typeof i.subtotal === "number",
    )
  );
}

export function esLlamada(v: unknown): v is LlamadaRespuesta {
  return esObjetoJson(v) && esTextoJson(v.id) && esTextoJson(v.creada_en);
}

export function crearServicioOrden(
  buscar: typeof fetch = (...args) => fetch(...args),
): ServicioOrden {
  const pedir = crearPeticion(buscar);
  const orden = async (
    metodo: string,
    ruta: string,
    opciones: Parameters<typeof pedir>[3],
  ) => (await pedir(metodo, ruta, esMiOrden, opciones))!.datos;
  return {
    agregar: (platilloId, cantidad, notas, signal) =>
      orden("POST", "/orden/items", {
        cuerpo: notas
          ? { platillo_id: platilloId, cantidad, notas }
          : { platillo_id: platilloId, cantidad },
        signal,
      }),
    cambiar: (itemId, cambios, signal) =>
      orden("PATCH", `/orden/items/${encodeURIComponent(itemId)}`, {
        cuerpo: cambios,
        signal,
      }),
    quitar: (itemId, signal) =>
      orden("DELETE", `/orden/items/${encodeURIComponent(itemId)}`, { signal }),
    confirmar: (clave, signal) =>
      orden("POST", "/orden/confirmar", {
        cabeceras: { "Idempotency-Key": clave },
        signal,
      }),
    deshacer: (signal) => orden("POST", "/orden/deshacer", { signal }),
    async llamarMesero(clave, signal) {
      return (await pedir("POST", "/llamar-mesero", esLlamada, {
        cabeceras: { "Idempotency-Key": clave },
        signal,
      }))!.datos;
    },
  };
}

export const servicioOrdenReal: ServicioOrden = crearServicioOrden();
