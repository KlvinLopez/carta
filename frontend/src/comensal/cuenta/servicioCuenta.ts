import type { components } from '../../compartido/api';
import { crearPeticion, deLaMesa, esObjetoJson, esTextoJson, type ComoSale } from '../entrada/servicio';

export type CuentaComensal = components['schemas']['CuentaComensal'];
export type Partida = components['schemas']['Partida'];

export type RespuestaCuenta = { sinCambios: true } | { sinCambios: false; cuenta: CuentaComensal; etag: string | null };

/** Cómo se tratan los platillos sin confirmar al cerrar la cuenta (409 `PENDIENTES_SIN_CONFIRMAR` si no se dice). */
export type PendientesAlCerrar = 'confirmar' | 'descartar';

/**
 * Lo que la cuenta del comensal necesita de `/api/v1/p/cuenta*` (la cookie viaja sola). Ningún cuerpo lleva precio ni
 * monto cobrado: sólo la propina que el comensal declara, en centavos (AC-37.5, AC-37.9; regla dura 4).
 */
export interface ServicioCuenta {
  /** `etag` es el de la última respuesta pintada; con 304 se conserva lo pintado. */
  obtener(etag: string | null, signal?: AbortSignal): Promise<RespuestaCuenta>;
  /** Cierra mi cuenta con la propina declarada (`null` = sin propina elegida). */
  cerrar(propinaCentavos: number | null, pendientes: PendientesAlCerrar | null, como?: ComoSale): Promise<CuentaComensal>;
  /** Cambia la propina declarada hasta que el personal valide el pago (AC-37.8). */
  cambiarPropina(propinaCentavos: number, como?: ComoSale): Promise<CuentaComensal>;
  /** «Ya pagué»: un aviso al personal, no un pago (AC-29.7). */
  yaPague(como?: ComoSale): Promise<CuentaComensal>;
  /**
   * «Yo pago la de Ana» (AC-31.14): el total que la persona vio viaja con la petición y, si ya no es ése, no pasa nada. Sin
   * `Idempotency-Key`: el servidor reconoce la repetición y contesta la cuenta tal cual.
   */
  tomarCuenta(miembroId: string, totalVistoCentavos: number, como?: ComoSale): Promise<CuentaComensal>;
}

const esEntero = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** Forma mínima que la pantalla usa: un 200 con otra cosa (HTML de un borde) no se pinta. */
export function esCuenta(v: unknown): v is CuentaComensal {
  return (
    esObjetoJson(v) &&
    esTextoJson(v.miembro_id) &&
    esTextoJson(v.estado) &&
    Array.isArray(v.partidas) &&
    v.partidas.every((p) => esObjetoJson(p) && esTextoJson(p.item_id) && esTextoJson(p.nombre) && esEntero(p.cantidad) && esEntero(p.subtotal_centavos)) &&
    esEntero(v.consumo_centavos) &&
    (v.propina_centavos === null || v.propina_centavos === undefined || esEntero(v.propina_centavos)) &&
    esEntero(v.total_a_cobrar_centavos)
  );
}

export function crearServicioCuenta(buscar: typeof fetch = (...args) => fetch(...args)): ServicioCuenta {
  const pedir = crearPeticion(buscar);
  const cuenta = async (metodo: string, ruta: string, opciones: Parameters<typeof pedir>[3]) => (await pedir(metodo, ruta, esCuenta, opciones))!.datos;
  return {
    async obtener(etag, signal) {
      const r = await pedir('GET', '/cuenta', esCuenta, { etag, signal });
      return r === null ? { sinCambios: true } : { sinCambios: false, cuenta: r.datos, etag: r.etag };
    },
    cerrar: (propinaCentavos, pendientes, como) =>
      cuenta('POST', '/cuenta/cerrar', { cuerpo: { propina_centavos: propinaCentavos, ...(pendientes ? { pendientes } : {}) }, cabeceras: deLaMesa(como) }),
    cambiarPropina: (propinaCentavos, como) => cuenta('PUT', '/cuenta/propina', { cuerpo: { propina_centavos: propinaCentavos }, cabeceras: deLaMesa(como) }),
    yaPague: (como) => cuenta('POST', '/cuenta/ya-pague', { cabeceras: deLaMesa(como) }),
    tomarCuenta: (miembroId, totalVistoCentavos, como) =>
      cuenta('POST', `/miembros/${encodeURIComponent(miembroId)}/tomar-cuenta`, { cuerpo: { total_visto_centavos: totalVistoCentavos }, cabeceras: deLaMesa(como) }),
  };
}

export const servicioCuentaReal: ServicioCuenta = crearServicioCuenta();
