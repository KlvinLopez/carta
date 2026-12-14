import type { ClienteHttp, LecturaConVersion } from '../../compartido/http';
import { ErrorApi } from '../../compartido/http';
import { FUENTE_CERRADA, FUENTE_CONECTANDO, type FuenteEventos } from '../../compartido/eventos/canal';
import {
  esComanda,
  esComandasOp,
  esLlamada,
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
 * El pase de línea vive 30 min en el servidor (`VIDA_PASE_LINEA`, `app/core/seguridad.py`) [supuesto]; el panel lo pide
 * otra vez al abrir una línea si el suyo tiene más de esto (`RENOVAR_PASE_LINEA_TRAS`, el mismo valor). La línea vive
 * ≤ 12 min: un pase así nunca vence con la línea abierta.
 */
export const RENOVAR_PASE_MS = 15 * 60_000;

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

  constructor(canje: Promise<void>, crear: () => FuenteEventos, alFallar: () => void) {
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
      },
      fallar,
    );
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

  async function leida<T>(ruta: string, valido: (v: unknown) => v is T, etag: string | null, signal?: AbortSignal): Promise<Leida<T>> {
    const r: LecturaConVersion<unknown> = await api.leerConVersion(ruta, { etag, signal });
    if (r.sinCambios) return r;
    if (!valido(r.datos)) throw invalida();
    return { sinCambios: false, datos: r.datos, etag: r.etag, fecha: r.fecha };
  }
  async function dato<T>(metodo: string, ruta: string, valido: (v: unknown) => v is T, cuerpo?: unknown, signal?: AbortSignal): Promise<T> {
    const r = await api.solicitar<unknown>(metodo, ruta, { cuerpo, signal });
    if (!valido(r)) throw invalida();
    return r;
  }
  const accion = (ruta: string, cuerpo?: unknown): Promise<MesaDetalleOp> => dato('POST', `${base}/pedidos${ruta}`, esMesaDetalleOp, cuerpo);

  async function canjear(): Promise<void> {
    if (paseEn !== null && ahora() - paseEn < RENOVAR_PASE_MS) return;
    await api.solicitar<void>('POST', `${base}/linea`);
    paseEn = ahora();
  }

  return {
    mesas: (etag, signal) => leida(`${base}/mesas-vivo`, esMesasOp, etag, signal),
    comandas: (etag, signal) => leida(`${base}/comandas`, esComandasOp, etag, signal),
    mesa: (mesaId, signal) => dato('GET', `${base}/mesas-vivo/${id(mesaId)}`, esMesaDetalleOp, undefined, signal),
    atenderComanda: (comandaId, signal) => dato('POST', `${base}/pedidos/comandas/${id(comandaId)}/atender`, esComanda, undefined, signal),
    servirComanda: (comandaId, signal) => dato('POST', `${base}/pedidos/comandas/${id(comandaId)}/servir`, esComanda, undefined, signal),
    atenderLlamada: (llamadaId, signal) => dato('POST', `${base}/pedidos/llamadas/${id(llamadaId)}/atender`, esLlamada, undefined, signal),
    cerrarCuentasMesa: (m, sesion) => accion(`/mesas/${id(m)}/cuentas/cerrar`, { sesion_id: sesion }),
    mesaLimpia: (m, sesion) => accion(`/mesas/${id(m)}/limpia`, { sesion_id: sesion }),
    reabrirMesa: (m, sesion) => accion(`/mesas/${id(m)}/reabrir`, { sesion_id: sesion }),
    liberar: (m, sesion, conCargos) => accion(`/mesas/${id(m)}/liberar`, { sesion_id: sesion, con_cargos: conCargos }),
    todoBien: (m, sesion) => accion(`/mesas/${id(m)}/todo-bien`, { sesion_id: sesion }),
    mandarRonda: (m, sesion) => accion(`/mesas/${id(m)}/mandar-ronda`, { sesion_id: sesion }),
    cambiarEntrada: (m, sesion, cerrada) => accion(`/mesas/${id(m)}/entrada`, { sesion_id: sesion, cerrada }),
    aprobar: (solicitud) => accion(`/solicitudes/${id(solicitud)}/aprobar`),
    rechazar: (solicitud) => accion(`/solicitudes/${id(solicitud)}/rechazar`),
    cerrarCuenta: (mi, sesion) => accion(`/miembros/${id(mi)}/cuenta/cerrar`, { sesion_id: sesion }),
    reabrirCuenta: (mi, sesion) => accion(`/miembros/${id(mi)}/cuenta/reabrir`, { sesion_id: sesion }),
    validarPago: (mi, sesion) => accion(`/miembros/${id(mi)}/pago/validar`, { sesion_id: sesion }),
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
      ),
  };
}
