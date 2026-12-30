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
  /** `clave` es el `Idempotency-Key` de este toque: repetirla no agrega otro y devuelve la orden como está ahora (T-4.140). */
  agregar(
    platilloId: string,
    cantidad: number,
    notas: string | null,
    clave: string,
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
  /**
   * «No voy a pedir» (AC-11.5): una orden confirmada y vacía que cuenta como lista en la ronda 1. Sin cuerpo y con
   * `Idempotency-Key`: la misma respuesta `MiOrden` que confirmar. 409 `RONDA_YA_ENVIADA` o `ORDEN_CON_PLATILLOS`.
   */
  noVoyAPedir(clave: string, signal?: AbortSignal): Promise<MiOrden>;
  llamarMesero(clave: string, signal?: AbortSignal): Promise<LlamadaRespuesta>;
}

const ESTADOS_ORDEN = ['armando', 'confirmada', 'enviada', 'cerrada'];
const esNumero = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Forma completa de una orden: también la que sale de `localStorage` (que cualquiera puede haber tocado). */
export function esMiOrden(v: unknown): v is MiOrden {
  return (
    esObjetoJson(v) &&
    esTextoJson(v.id) &&
    esTextoJson(v.estado) &&
    ESTADOS_ORDEN.includes(v.estado) &&
    esNumero(v.subtotal) &&
    Array.isArray(v.items) &&
    v.items.every(
      (i) =>
        esObjetoJson(i) &&
        esTextoJson(i.id) &&
        esTextoJson(i.platillo_id) &&
        esTextoJson(i.nombre) &&
        typeof i.cantidad === 'number' &&
        Number.isInteger(i.cantidad) &&
        i.cantidad >= 1 &&
        i.cantidad <= 99 &&
        (i.notas === undefined || i.notas === null || esTextoJson(i.notas)) &&
        esNumero(i.precio_unitario) &&
        esNumero(i.subtotal),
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
    agregar: (platilloId, cantidad, notas, clave, signal) =>
      orden("POST", "/orden/items", {
        cabeceras: { "Idempotency-Key": clave },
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
    noVoyAPedir: (clave, signal) =>
      orden("POST", "/orden/no-voy-a-pedir", {
        cabeceras: { "Idempotency-Key": clave },
        signal,
      }),
    async llamarMesero(clave, signal) {
      return (await pedir("POST", "/llamar-mesero", esLlamada, {
        cabeceras: { "Idempotency-Key": clave },
        signal,
      }))!.datos;
    },
  };
}

export const servicioOrdenReal: ServicioOrden = crearServicioOrden();
