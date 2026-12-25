import type { ClienteHttp, LecturaConVersion } from '../../compartido/http';
import { ErrorApi } from '../../compartido/http';
import { FUENTE_CERRADA, FUENTE_CONECTANDO, type FuenteEventos } from '../../compartido/eventos/canal';
import { conPlazo } from '../gestion/plazo';
import {
  esComanda,
  esComandasOp,
  esLlamada,
  esLlaveDada,
  esMesaDetalleOp,
  esMesasOp,
  type Leida,
  type MesaDetalleOp,
  type ServicioPiso,
} from '../../personal/servicio';

/**
 * La línea del panel de un restaurante (ADR-018 punto 9 y su enmienda del 14 de diciembre): el `rid` de la ruta elige qué
 * pase manda el navegador (uno por restaurante, cada uno en su `Path`) y el servidor exige que sea el del pase firmado.
 */
export const rutaEventosDueno = (rid: string) => `/api/v1/admin/eventos/${encodeURIComponent(rid)}`;
/**
 * El pase de línea vive 30 min en el servidor (`VIDA_PASE_LINEA`, `app/core/seguridad.py`) [supuesto]. El panel lo pide
 * al abrir una línea si el suyo tiene más de esto, y **con el token** cada vez que pasa este tiempo con la línea abierta
 * (`RENOVAR_PASE_LINEA_TRAS`, el mismo valor): tras cada cierre programado el navegador reconecta solo, sin pasar por el
 * panel, así que renovar sólo al crear la línea la dejaba llegar con el pase vencido (ronda de la maestra, B2).
 */
export const RENOVAR_PASE_MS = 15 * 60_000;
/** Tras un fallo transitorio de la renovación (sin red, 5xx, 429), otro intento a este plazo; la línea sigue abierta. */
export const REINTENTO_RENOVACION_MS = 60_000;

/** Una renovación que no tiene sentido repetir: el token ya no vale o ya no es dueño (la línea se entera por su `fin`). */
const esDefinitivo = (error: unknown) => error instanceof ErrorApi && [401, 403, 404].includes(error.estado);

export interface OpcionesPedidos {
  /** `EventSource` real por omisión (mismo origen: la cookie del pase viaja sola). */
  crearFuente?: (ruta: string) => FuenteEventos;
  ahora?: () => number;
}

/**
 * `EventSource` no manda `Authorization`: antes de abrir la línea se canjea el token por el pase (cookie `HttpOnly`
 * sólo para `/api/v1/admin/eventos`). Mientras tanto la fuente está `CONNECTING`; si el canje falla queda `CLOSED` con
 * un `error`, como un `EventSource` que recibió un 4xx, y el canal lo trata igual (lee antes de recrearla).
 */
export class FuenteConPase implements FuenteEventos {
  private real: FuenteEventos | null = null;
  private propio = FUENTE_CONECTANDO;
  private cerrada = false;
  private readonly oyentes: [string, (e: Event) => void][] = [];

  private temporizador: ReturnType<typeof setTimeout> | undefined;

  /**
   * `renovar` vuelve a canjear el pase con el token; se llama cada `RENOVAR_PASE_MS` mientras la fuente esté abierta y
   * nunca después de `close()` (con la página oculta el canal cierra la línea: no queda temporizador ni petición).
   */
  constructor(
    canje: Promise<void>,
    crear: () => FuenteEventos,
    alFallar: () => void,
    renovar?: () => Promise<void>,
    /** Cuánto falta para la primera renovación (el pase reusado puede tener ya unos minutos). */
    primeraEn: () => number = () => RENOVAR_PASE_MS,
  ) {
    const fallar = () => {
      if (this.cerrada) return;
      alFallar();
      this.propio = FUENTE_CERRADA;
      for (const [tipo, oyente] of this.oyentes) if (tipo === 'error') oyente(new Event('error'));
    };
    canje.then(
      () => {
        if (this.cerrada) return;
        let real: FuenteEventos;
        try {
          real = crear();
        } catch {
          return fallar();
        }
        this.real = real;
        // Un `error` antes de abrir (pase vencido o perdido, 401): el siguiente intento vuelve a canjear.
        real.addEventListener('error', () => {
          if (real.readyState === FUENTE_CERRADA) alFallar();
        });
        for (const [tipo, oyente] of this.oyentes) real.addEventListener(tipo, oyente);
        // Entre 0 y 15 min: con el reloj hacia atrás la edad del pase no puede alejar la renovación.
        if (renovar) this.programar(renovar, Math.min(RENOVAR_PASE_MS, Math.max(0, primeraEn())));
      },
      fallar,
    );
  }

  private programar(renovar: () => Promise<void>, enMs: number) {
    clearTimeout(this.temporizador);
    this.temporizador = setTimeout(() => {
      this.temporizador = undefined;
      if (this.cerrada) return;
      renovar().then(
        () => {
          if (!this.cerrada) this.programar(renovar, RENOVAR_PASE_MS);
        },
        (error: unknown) => {
          // Un 401 o un 404 no se repite (sin bucle); lo transitorio se reintenta sin cerrar la línea.
          if (!this.cerrada && !esDefinitivo(error)) this.programar(renovar, REINTENTO_RENOVACION_MS);
        },
      );
    }, enMs);
  }

  get readyState(): number {
    return this.real?.readyState ?? this.propio;
  }

  addEventListener(tipo: string, oyente: (e: Event) => void) {
    this.oyentes.push([tipo, oyente]);
    this.real?.addEventListener(tipo, oyente);
  }

  close() {
    this.cerrada = true;
    clearTimeout(this.temporizador);
    this.temporizador = undefined;
    this.propio = FUENTE_CERRADA;
    this.real?.close();
  }
}

function invalida(): ErrorApi {
  return new ErrorApi(0, 'RESPUESTA_INVALIDA', 'Algo salió mal de nuestro lado. Inténtalo de nuevo en un momento.');
}

/**
 * Pedidos en vivo del dueño (T-3.7): la misma vista del personal sobre `/admin/restaurantes/{rid}` con el token del
 * operador (`ClienteHttp`). Las acciones son las de `/op` bajo `/pedidos`, con los mismos cuerpos.
 */
export function crearServicioPedidos(api: ClienteHttp, rid: string, opciones: OpcionesPedidos = {}): ServicioPiso {
  const ahora = opciones.ahora ?? (() => Date.now());
  const crearFuente = opciones.crearFuente ?? ((ruta: string) => new EventSource(ruta));
  const base = `/admin/restaurantes/${encodeURIComponent(rid)}`;
  const id = encodeURIComponent;
  let paseEn: number | null = null;

  async function leida<T>(ruta: string, valido: (v: unknown) => v is T, etag: string | null, signal?: AbortSignal, esperada?: string | null): Promise<Leida<T>> {
    // Como las del comensal y del personal. Sin plazo, una que nadie contesta deja al canal esperándola: ni otra lectura
    // ni otra línea hasta que la persona vuelva a abrir la página (T-4.89).
    const r: LecturaConVersion<unknown> = await conPlazo((corte) => api.leerConVersion(ruta, { etag, signal: corte, esperada }), signal);
    if (r.sinCambios) return r;
    if (!valido(r.datos)) throw invalida();
    return { ...r, datos: r.datos };
  }
  async function dato<T>(metodo: string, ruta: string, valido: (v: unknown) => v is T, cuerpo?: unknown, signal?: AbortSignal): Promise<T> {
    const r = await api.solicitar<unknown>(metodo, ruta, { cuerpo, signal });
    if (!valido(r)) throw invalida();
    return r;
  }
  const accion = (ruta: string, cuerpo?: unknown): Promise<MesaDetalleOp> => dato('POST', `${base}/pedidos${ruta}`, esMesaDetalleOp, cuerpo);

  async function canjear(forzar = false): Promise<void> {
    // Una edad negativa (el reloj retrocedió) no cuenta como pase fresco: se canjea de nuevo.
    const edad = paseEn === null ? null : ahora() - paseEn;
    if (!forzar && edad !== null && edad >= 0 && edad < RENOVAR_PASE_MS) return;
    await api.solicitar<void>('POST', `${base}/linea`);
    paseEn = ahora();
  }

  return {
    mesas: (etag, signal, esperada) => leida(`${base}/mesas-vivo`, esMesasOp, etag, signal, esperada),
    comandas: (etag, signal, esperada) => leida(`${base}/comandas`, esComandasOp, etag, signal, esperada),
    mesa: (mesaId, signal) => conPlazo((corte) => dato('GET', `${base}/mesas-vivo/${id(mesaId)}`, esMesaDetalleOp, undefined, corte), signal),
    atenderComanda: (comandaId, signal) => dato('POST', `${base}/pedidos/comandas/${id(comandaId)}/atender`, esComanda, undefined, signal),
    servirComanda: (comandaId, signal) => dato('POST', `${base}/pedidos/comandas/${id(comandaId)}/servir`, esComanda, undefined, signal),
    atenderLlamada: (llamadaId, signal) => dato('POST', `${base}/pedidos/llamadas/${id(llamadaId)}/atender`, esLlamada, undefined, signal),
    cerrarCuentasMesa: (m, sesion) => accion(`/mesas/${id(m)}/cuentas/cerrar`, { sesion_id: sesion }),
    mesaLimpia: (m, sesion) => accion(`/mesas/${id(m)}/limpia`, { sesion_id: sesion }),
    reabrirMesa: (m, sesion) => accion(`/mesas/${id(m)}/reabrir`, { sesion_id: sesion }),
    liberar: (m, sesion, conCargos, motivo) => accion(`/mesas/${id(m)}/liberar`, { sesion_id: sesion, con_cargos: conCargos, ...(motivo ? { motivo } : {}) }),
    darEntrada: (m, sesion, cupo) =>
      dato('POST', `${base}/pedidos/mesas/${id(m)}/dar-entrada`, esLlaveDada, { sesion_id: sesion, ...(cupo === undefined ? {} : { cupo }) }),
    regresar: (m) => accion(`/mesas/${id(m)}/regresar`),
    todoBien: (m, sesion) => accion(`/mesas/${id(m)}/todo-bien`, { sesion_id: sesion }),
    mandarRonda: (m, sesion) => accion(`/mesas/${id(m)}/mandar-ronda`, { sesion_id: sesion }),
    cambiarEntrada: (m, sesion, cerrada) => accion(`/mesas/${id(m)}/entrada`, { sesion_id: sesion, cerrada }),
    cerrarCuenta: (mi, sesion) => accion(`/miembros/${id(mi)}/cuenta/cerrar`, { sesion_id: sesion }),
    reabrirCuenta: (mi, sesion) => accion(`/miembros/${id(mi)}/cuenta/reabrir`, { sesion_id: sesion }),
    validarPago: (mi, sesion, visto) => accion(`/miembros/${id(mi)}/pago/validar`, { sesion_id: sesion, total_visto_centavos: visto }),
    quitar: (mi, sesion) => accion(`/miembros/${id(mi)}/quitar`, { sesion_id: sesion }),
    perdioSuLugar: (mi, sesion) => accion(`/miembros/${id(mi)}/flotante`, { sesion_id: sesion }),
    pasarCuenta: (mi, sesion, destino) => accion(`/miembros/${id(mi)}/pasar-cuenta`, { sesion_id: sesion, destino_miembro_id: destino }),
    cancelarItem: (item, sesion) => accion(`/items/${id(item)}/cancelar`, { sesion_id: sesion }),
    abrirLinea: () =>
      new FuenteConPase(
        canjear(),
        () => crearFuente(rutaEventosDueno(rid)),
        () => {
          paseEn = null;
        },
        () => canjear(true),
        () => (paseEn === null ? 0 : RENOVAR_PASE_MS - (ahora() - paseEn)),
      ),
  };
}
