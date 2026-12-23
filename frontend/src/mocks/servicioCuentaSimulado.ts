import { erroresDePeticion } from '../admin/gestion/utilesContrato';
import type { CuentaComensal, Partida, PendientesAlCerrar, ServicioCuenta } from '../comensal/cuenta/servicioCuenta';
import type { ItemDeOrden } from '../comensal/orden/servicioOrden';
import type { ErrorApi } from '../compartido/http';
import { errorSimulado } from './servicioEntradaSimulado';

type Metodo = keyof ServicioCuenta;

/** Los mismos topes que `app/schemas/ciclo.py`: el total (consumo + propina) cabe en `Centavos`. */
const TOPE_TOTAL_CENTAVOS = 2_000_000_000;

export const MIEMBRO_CUENTA = '00000000-0000-4000-8000-000000000001';

export interface OpcionesCuentaSimulado {
  /** Lo que se consumió (centavos por partida); por omisión $480: dos platillos de $145 y $190. */
  partidas?: { nombre: string; cantidad: number; subtotalCentavos: number }[];
  /** Ítems sin confirmar de mi orden: sin `pendientes` el cierre da 409 `PENDIENTES_SIN_CONFIRMAR`. */
  pendientesSinConfirmar?: number;
  /** Lo que suman los platillos sin confirmar al confirmarlos al cerrar (centavos): el consumo sube. */
  pendientesCentavos?: number;
  /** Cada vez que la cuenta cambia en el servidor (lo que luego entrega el canal como un cambio de mi estado). */
  alCambiar?: (cuenta: CuentaComensal) => void;
}

const PARTIDAS_BASE = [
  { nombre: 'Enchiladas suizas', cantidad: 2, subtotalCentavos: 29000 },
  { nombre: 'Agua de jamaica', cantidad: 2, subtotalCentavos: 19000 },
];

/**
 * Servicio en memoria con la forma del contrato de la cuenta (`app/schemas/ciclo.py`) y las reglas de
 * `app/services/ciclo.py` (T-3.8): cerrar con ítems sin confirmar es 409 salvo que se diga qué hacer, la propina
 * declarada sólo cambia con la cuenta cerrada y sin pago validado, y repetir cerrar o «ya pagué» no cambia nada.
 */
export function crearServicioCuentaSimulado(opciones: OpcionesCuentaSimulado = {}) {
  let n = 0;
  let version = 0;
  /** Cada cierre lleva su hora, como en la base: dos cierres de la misma cuenta se distinguen. */
  let cierres = 0;
  const horaDeCierre = () => new Date(Date.UTC(2026, 11, 7, 21, 0, cierres++)).toISOString();
  let pendientes = opciones.pendientesSinConfirmar ?? 0;
  /** La propina declarada se queda en el miembro al reabrir (`ciclo.reabrir_cuenta`), aunque abierta no se vea. */
  let declarada: number | null = null;
  const llamadas: { metodo: Metodo; argumentos: unknown[] }[] = [];
  const fallos: Partial<Record<Metodo, ErrorApi[]>> = {};
  const retenidas: Partial<Record<Metodo, Promise<void>>> = {};
  const tardias: Partial<Record<Metodo, Promise<void>>> = {};

  const partidas: Partida[] = (opciones.partidas ?? PARTIDAS_BASE).map((p) => ({
    item_id: `00000000-0000-4000-8000-0000000b${String(++n).padStart(4, '0')}`,
    platillo_id: `00000000-0000-4000-8000-0000000f${String(n).padStart(4, '0')}`,
    nombre: p.nombre,
    cantidad: p.cantidad,
    notas: null,
    precio_unitario: p.subtotalCentavos / p.cantidad / 100,
    subtotal_centavos: p.subtotalCentavos,
    pidio: MIEMBRO_CUENTA,
    origen: 'comensal',
    estado: 'vigente',
    cancelada: null,
    responde: [{ miembro_id: MIEMBRO_CUENTA, parte_pb: 10000, importe_centavos: p.subtotalCentavos }],
  }));
  const consumo = partidas.reduce((t, p) => t + p.subtotal_centavos, 0);
  let cuenta: CuentaComensal = {
    miembro_id: MIEMBRO_CUENTA,
    estado: 'pidiendo',
    partidas,
    consumo_centavos: consumo,
    propina_centavos: null,
    total_a_cobrar_centavos: consumo,
    cerrada: null,
    aviso_pagado_en: null,
    pago_validado: null,
  };

  async function entrar(metodo: Metodo, ...argumentos: unknown[]) {
    llamadas.push({ metodo, argumentos });
    await retenidas[metodo];
    const fallo = fallos[metodo]?.shift();
    if (fallo) throw fallo;
  }
  const actualizar = (cambios: Partial<CuentaComensal>) => {
    cuenta = { ...cuenta, ...cambios };
    cuenta.total_a_cobrar_centavos = cuenta.consumo_centavos + (cuenta.propina_centavos ?? 0);
    version += 1;
    opciones.alCambiar?.(structuredClone(cuenta));
  };
  const validar = (esquema: string, cuerpo: unknown) => {
    if (erroresDePeticion(esquema, cuerpo)) throw errorSimulado(422, 'PAYLOAD_INVALIDO', 'Dato inválido.');
  };
  const copia = () => structuredClone(cuenta);
  /** La respuesta de una acción ya aplicada: la foto es la de ese momento, aunque tarde en llegar. */
  async function responder(metodo: Metodo) {
    const foto = copia();
    await tardias[metodo];
    return foto;
  }

  const servicio: ServicioCuenta = {
    async obtener(etag) {
      // La foto se toma al pedir (no al responder): una respuesta lenta llega con lo que había entonces, como el servidor.
      const foto = copia();
      const actual = `"cuenta-${version}"`;
      await entrar('obtener', etag);
      if (etag === actual) return { sinCambios: true };
      return { sinCambios: false, cuenta: foto, etag: actual };
    },
    async cerrar(propina, pend: PendientesAlCerrar | null) {
      await entrar('cerrar', propina, pend);
      validar('CerrarMiCuenta', { propina_centavos: propina, ...(pend ? { pendientes: pend } : {}) });
      if (cuenta.estado !== 'pidiendo') return responder('cerrar'); // cerrarla otra vez devuelve la cuenta tal cual
      if (pendientes > 0 && !pend) throw errorSimulado(409, 'PENDIENTES_SIN_CONFIRMAR', 'Tienes platillos sin confirmar.');
      if (cuenta.consumo_centavos + (propina ?? 0) > TOPE_TOTAL_CENTAVOS) {
        throw errorSimulado(422, 'TOTAL_FUERA_DE_RANGO', 'El total de tu cuenta pasa del máximo.');
      }
      const sube = pend === 'confirmar' ? (opciones.pendientesCentavos ?? 0) : 0;
      pendientes = 0;
      if (sube > 0) {
        cuenta = { ...cuenta, consumo_centavos: cuenta.consumo_centavos + sube };
      }
      actualizar({ estado: 'cuenta_cerrada', propina_centavos: propina, cerrada: { en: horaDeCierre(), por: { tipo: 'comensal' } } });
      return responder('cerrar');
    },
    async cambiarPropina(propina) {
      await entrar('cambiarPropina', propina);
      validar('PropinaDeclarada', { propina_centavos: propina });
      if (cuenta.pago_validado) throw errorSimulado(409, 'PAGO_YA_VALIDADO', 'El personal ya validó tu pago.');
      if (cuenta.estado === 'pidiendo') throw errorSimulado(409, 'CUENTA_ABIERTA', 'Tu propina se declara al cerrar la cuenta.');
      if (cuenta.consumo_centavos + propina > TOPE_TOTAL_CENTAVOS) throw errorSimulado(422, 'TOTAL_FUERA_DE_RANGO', 'El total de tu cuenta pasa del máximo.');
      actualizar({ propina_centavos: propina });
      return responder('cambiarPropina');
    },
    async yaPague() {
      await entrar('yaPague');
      if (cuenta.estado === 'pidiendo') throw errorSimulado(409, 'CUENTA_ABIERTA', 'Tu cuenta sigue abierta.');
      if (!cuenta.aviso_pagado_en) actualizar({ aviso_pagado_en: '2026-12-07T21:05:00Z' });
      return responder('yaPague');
    },
  };

  /** Como `ciclo._cuenta_del_comensal`: el nombre de un operador nunca llega al comensal. */
  const autor = (tipo: 'personal' | 'operador', nombre: string) => ({ tipo, nombre: tipo === 'operador' ? 'El encargado' : nombre });

  /** `ciclo._cerrar_cuenta`: cerrar una cuenta que ya está cerrada no cambia quién la cerró. */
  const cerrarDesdeFuera = (propina: number | null, por: NonNullable<CuentaComensal['cerrada']>['por']) => {
    if (cuenta.estado !== 'pidiendo') return;
    actualizar({ estado: 'cuenta_cerrada', propina_centavos: propina ?? declarada, cerrada: { en: horaDeCierre(), por } });
  };

  return {
    servicio,
    llamadas,
    cuenta: copia,
    /** Ítems de la orden que ya son cargos de esta cuenta (mismos `item_id`): lo confirmado antes de cerrar. */
    anotarItems(items: ItemDeOrden[]) {
      const nuevas: Partida[] = items.map((i) => ({
        ...partidas[0]!,
        item_id: i.id,
        platillo_id: i.platillo_id,
        nombre: i.nombre,
        cantidad: i.cantidad,
        precio_unitario: i.precio_unitario,
        subtotal_centavos: Math.round(i.subtotal * 100),
        responde: [{ miembro_id: MIEMBRO_CUENTA, parte_pb: 10000, importe_centavos: Math.round(i.subtotal * 100) }],
      }));
      const todas = [...cuenta.partidas, ...nuevas];
      cuenta = { ...cuenta, partidas: todas, consumo_centavos: todas.reduce((t, p) => t + p.subtotal_centavos, 0) };
      version += 1;
    },
    /**
     * El personal cerró la cuenta de este comensal (AC-29.8, AC-31.3: «Marisol cerró tu cuenta»). `nombre` es el de la
     * cuenta de quien lo hizo; con `operador` fue el dueño desde su panel y sale como «El encargado» (AC-29.17).
     */
    cerrarPorPersonal(nombre: string, propina: number | null = null, tipo: 'personal' | 'operador' = 'personal') {
      cerrarDesdeFuera(propina, autor(tipo, nombre));
    },
    /** La cerró el servidor solo (`por.tipo = sistema`, sin nombre). */
    cerrarPorSistema() {
      cerrarDesdeFuera(null, { tipo: 'sistema' });
    },
    /** El personal validó el pago: la propina ya no se puede cambiar (AC-37.8). */
    validarPago(nombre: string, tipo: 'personal' | 'operador' = 'personal') {
      actualizar({ estado: 'pagada', pago_validado: { en: '2026-12-07T21:10:00Z', por: autor(tipo, nombre) } });
    },
    /** El personal reabrió la cuenta (AC-29.x): vuelve a pedir. */
    reabrir() {
      declarada = cuenta.propina_centavos ?? declarada;
      actualizar({ estado: 'pidiendo', propina_centavos: null, cerrada: null, aviso_pagado_en: null, pago_validado: null });
    },
    fijarPendientes(cantidad: number) {
      pendientes = cantidad;
    },
    /** El servidor aplica la acción ya; la respuesta llega al soltar. */
    retenerRespuesta(metodo: Metodo) {
      let soltar!: () => void;
      tardias[metodo] = new Promise<void>((r) => (soltar = r));
      return () => {
        soltar();
        delete tardias[metodo];
      };
    },
    fallarUnaVez(metodo: Metodo, error: ErrorApi) {
      (fallos[metodo] ??= []).push(error);
    },
    retener(metodo: Metodo) {
      let soltar!: () => void;
      retenidas[metodo] = new Promise<void>((r) => (soltar = r));
      return () => {
        soltar();
        delete retenidas[metodo];
      };
    },
  };
}
