import { erroresDePeticion, validador } from '../admin/gestion/utilesContrato';
import type { CuentaComensal, Partida, PendientesAlCerrar, ServicioCuenta } from '../comensal/cuenta/servicioCuenta';
import type { SesionEstado } from '../comensal/entrada/servicio';
import type { ItemDeOrden } from '../comensal/orden/servicioOrden';
import { ErrorApi } from '../compartido/http';
import { comoCompara, type Salida } from './mesaQueSeVe';
import { errorSimulado } from './servicioEntradaSimulado';

type Metodo = keyof ServicioCuenta;

/** Los mismos topes que `app/schemas/ciclo.py`: el total (consumo + propina) cabe en `Centavos`. */
const TOPE_TOTAL_CENTAVOS = 2_000_000_000;

export const MIEMBRO_CUENTA = '00000000-0000-4000-8000-000000000001';

let comprobarCuenta: ReturnType<typeof validador> | null = null;

/** Una partida de la cuenta como la arma quien escribe una prueba. */
export interface PartidaSimulada {
  nombre: string;
  cantidad: number;
  subtotalCentavos: number;
  /** La ronda en que salió (AC-12.7); `null` = sin enviar. Sin ella, como el servidor de antes: el campo no viaja. */
  ronda?: number | null;
  /** Quién lo pidió; por omisión, el dueño de la cuenta. */
  pidio?: string;
  /** La canceló el personal: se dice y no suma. */
  cancelada?: boolean;
  /** La nota que escribió quien lo pidió. */
  notas?: string;
}

export interface OpcionesCuentaSimulado {
  /** Lo que se consumió (centavos por partida); por omisión $480: dos platillos de $145 y $190. */
  partidas?: PartidaSimulada[];
  /** Ítems sin confirmar de mi orden: sin `pendientes` el cierre da 409 `PENDIENTES_SIN_CONFIRMAR`. */
  pendientesSinConfirmar?: number;
  /** Lo que suman los platillos sin confirmar al confirmarlos al cerrar (centavos): el consumo sube. */
  pendientesCentavos?: number;
  /** Cada vez que la cuenta cambia en el servidor (lo que luego entrega el canal como un cambio de mi estado). */
  alCambiar?: (cuenta: CuentaComensal) => void;
  /** Cada vez que cambian las cuentas que quedaron en la mesa (lo que entrega `GET /p/sesion` en `cuentas_en_la_mesa`). */
  alCambiarMesa?: (cuentas: CuentaEnLaMesa[]) => void;
}

export type CuentaEnLaMesa = NonNullable<SesionEstado['cuentas_en_la_mesa']>[number];

/** Una cuenta que alguien dejó en la mesa, como la arma quien escribe una prueba. */
export interface CuentaDejada {
  miembroId: string;
  alias: string;
  color?: string;
  platillos?: { nombre: string; cantidad: number; importeCentavos: number }[];
}

const DEJADOS_BASE = [{ nombre: 'Cerveza', cantidad: 2, importeCentavos: 13000 }];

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
  /** Las cuentas que quedaron en la mesa (`ciclo.cuentas_en_la_mesa`) y quién se quedó con las que ya no están. */
  let enLaMesa: CuentaEnLaMesa[] = [];
  const tomadas = new Map<string, { miembro_id: string; alias: string }>();
  const llamadas: { metodo: Metodo; argumentos: unknown[] }[] = [];
  const fallos: Partial<Record<Metodo, ErrorApi[]>> = {};
  const retenidas: Partial<Record<Metodo, Promise<void>>> = {};
  const tardias: Partial<Record<Metodo, Promise<void>>> = {};
  /** Acciones que el servidor aplica y cuya respuesta no llega. */
  const perdidas: Partial<Record<Metodo, number>> = {};

  const armarPartidas = (dadas: PartidaSimulada[], previas: Partida[] = []): Partida[] => dadas.map((p, i) => ({
    // Como el servidor, un platillo que ya estaba conserva su id.
    item_id: previas[i]?.item_id ?? `00000000-0000-4000-8000-0000000b${String(++n).padStart(4, '0')}`,
    platillo_id: `00000000-0000-4000-8000-0000000f${String(n).padStart(4, '0')}`,
    nombre: p.nombre,
    cantidad: p.cantidad,
    notas: p.notas ?? null,
    precio_unitario: p.subtotalCentavos / p.cantidad / 100,
    subtotal_centavos: p.subtotalCentavos,
    pidio: p.pidio ?? MIEMBRO_CUENTA,
    ...(p.ronda === undefined ? {} : { ronda: p.ronda }),
    origen: 'comensal',
    estado: p.cancelada ? 'cancelado_personal' : 'vigente',
    cancelada: p.cancelada ? { en: '2026-12-29T20:20:00Z', por: { tipo: 'personal', nombre: 'Marisol' } } : null,
    responde: [{ miembro_id: MIEMBRO_CUENTA, parte_pb: 10000, importe_centavos: p.subtotalCentavos }],
  }));
  const sumar = (lista: Partida[]) => lista.filter((p) => p.estado === 'vigente').reduce((t, p) => t + p.subtotal_centavos, 0);
  const partidas = armarPartidas(opciones.partidas ?? PARTIDAS_BASE);
  const consumo = sumar(partidas);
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
  const conTotal = (c: Omit<CuentaEnLaMesa, 'total_centavos'>): CuentaEnLaMesa => ({ ...c, total_centavos: c.platillos.reduce((t, p) => t + p.importe_centavos, 0) });
  const platillosDejados = (platillos: NonNullable<CuentaDejada['platillos']>) =>
    platillos.map((p) => ({ platillo_id: `00000000-0000-4000-8000-0000000f${String(++n).padStart(4, '0')}`, nombre: p.nombre, cantidad: p.cantidad, importe_centavos: p.importeCentavos }));
  const avisarMesa = () => opciones.alCambiarMesa?.(structuredClone(enLaMesa));
  /** Rechazo con `detalles`, como la envoltura del contrato. */
  const conflicto = (codigo: string, mensaje: string, detalles: Record<string, unknown>) => new ErrorApi(409, codigo, mensaje, detalles, 'req-simulado', null);
  const validar = (esquema: string, cuerpo: unknown) => {
    if (erroresDePeticion(esquema, cuerpo)) throw errorSimulado(422, 'PAYLOAD_INVALIDO', 'Dato inválido.');
  };
  const copia = () => structuredClone(cuenta);
  /** La respuesta de una acción ya aplicada: la foto es la de ese momento, aunque tarde en llegar. */
  async function responder(metodo: Metodo) {
    const foto = copia();
    await tardias[metodo];
    if (perdidas[metodo]) {
      perdidas[metodo]! -= 1;
      throw new ErrorApi(0, 'SIN_RED', 'No pudimos conectarnos.', {}, 'req-simulado', null);
    }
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
      // T-4.52: con una cuenta en la mesa nadie cierra la suya, y se dice antes que «pendientes».
      if (enLaMesa.length > 0) {
        const c = enLaMesa[0]!;
        throw conflicto('CUENTA_EN_LA_MESA', `La cuenta de ${c.alias} quedó en la mesa. Alguien tiene que pagarla para que cierren las demás.`, { cuentas: enLaMesa.map(({ miembro_id, alias, total_centavos }) => ({ miembro_id, alias, total_centavos })) });
      }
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
    async tomarCuenta(miembroId, totalVistoCentavos) {
      await entrar('tomarCuenta', miembroId, totalVistoCentavos);
      validar('TomarCuenta', { total_visto_centavos: totalVistoCentavos });
      // El orden de `correcciones.tomar_cuenta`: quién la tiene ya, mi pago, si sigue en la mesa y el total.
      const paga = tomadas.get(miembroId);
      if (paga) {
        if (paga.miembro_id === cuenta.miembro_id) return responder('tomarCuenta');
        throw conflicto('CUENTA_YA_TOMADA', `${paga.alias} ya paga esa cuenta.`, { miembro_id: miembroId, la_paga: paga });
      }
      if (cuenta.pago_validado) throw errorSimulado(409, 'PAGO_YA_VALIDADO', 'Tu pago ya se validó.');
      const dejada = enLaMesa.find((c) => c.miembro_id === miembroId);
      if (!dejada) throw errorSimulado(404, 'MIEMBRO_NO_ENCONTRADO', 'Esa cuenta ya no está en la mesa.');
      if (dejada.total_centavos !== totalVistoCentavos) throw conflicto('TOTAL_CAMBIADO', 'El total cambió.', { miembro_id: miembroId, total_centavos: dejada.total_centavos });
      // Con lo que ya lleva y su propina tiene que seguir cabiendo (AC-31.16); si no, no se mueve nada.
      if (cuenta.total_a_cobrar_centavos + dejada.total_centavos > TOPE_TOTAL_CENTAVOS) throw errorSimulado(422, 'TOTAL_FUERA_DE_RANGO', 'El total de tu cuenta pasa del máximo.');
      const nuevas: Partida[] = dejada.platillos.map((p) => ({
        ...partidas[0]!,
        item_id: `00000000-0000-4000-8000-0000000b${String(++n).padStart(4, '0')}`,
        platillo_id: p.platillo_id,
        nombre: p.nombre,
        cantidad: p.cantidad,
        notas: null, // la nota de quien lo pidió no viaja a quien paga
        precio_unitario: p.importe_centavos / p.cantidad / 100,
        subtotal_centavos: p.importe_centavos,
        pidio: miembroId,
        responde: [{ miembro_id: cuenta.miembro_id, parte_pb: 10000, importe_centavos: p.importe_centavos }],
      }));
      tomadas.set(miembroId, { miembro_id: cuenta.miembro_id, alias: 'yo' });
      enLaMesa = enLaMesa.filter((c) => c.miembro_id !== miembroId);
      // Sólo se mueven los cargos: la propina, el estado y quién la cerró quedan; el aviso de «ya pagué» se borra.
      actualizar({ partidas: [...cuenta.partidas, ...nuevas], consumo_centavos: cuenta.consumo_centavos + dejada.total_centavos, aviso_pagado_en: null });
      avisarMesa();
      comprobarCuenta ??= validador('CuentaComensal');
      const { valido, errores } = comprobarCuenta(cuenta);
      if (!valido) throw new Error(`La cuenta simulada no cumple el contrato: ${errores}`);
      return responder('tomarCuenta');
    },
    async yaPague() {
      await entrar('yaPague');
      if (cuenta.estado === 'pidiendo') throw errorSimulado(409, 'CUENTA_ABIERTA', 'Tu cuenta sigue abierta.');
      if (!cuenta.aviso_pagado_en) actualizar({ aviso_pagado_en: '2026-12-07T21:05:00Z' });
      return responder('yaPague');
    },
  };

  /** Como en la orden: la sesión del pase, para comparar la mesa que se veía (AC-34.7). */
  let sesionDelPase: () => string | null = () => null;
  const salidas: Salida[] = [];
  comoCompara(servicio, { cerrar: 2, cambiarPropina: 1, yaPague: 0, tomarCuenta: 2 }, () => sesionDelPase(), salidas);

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
    salidas,
    compararCon(sesion: () => string | null) {
      sesionDelPase = sesion;
    },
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
    /** El personal dejó la cuenta de alguien en la mesa («perdió su lugar»). */
    dejarEnLaMesa(dejada: CuentaDejada) {
      tomadas.delete(dejada.miembroId);
      const nueva = conTotal({ miembro_id: dejada.miembroId, alias: dejada.alias, color_avatar: dejada.color ?? '#B8860B', platillos: platillosDejados(dejada.platillos ?? DEJADOS_BASE) });
      // Una cuenta en $0 no queda en la mesa (`ciclo.cuentas_en_la_mesa`).
      if (nueva.total_centavos > 0) enLaMesa = [...enLaMesa, nueva];
      avisarMesa();
    },
    /** Le cancelaron o le agregaron platillos a la cuenta que quedó: cambia su total. */
    cambiarLaDejada(miembroId: string, platillos: NonNullable<CuentaDejada['platillos']>) {
      enLaMesa = enLaMesa.map((c) => (c.miembro_id === miembroId ? conTotal({ ...c, platillos: platillosDejados(platillos) }) : c)).filter((c) => c.total_centavos > 0);
      avisarMesa();
    },
    /** Deja de estar en la mesa: el personal la pasó, o le cancelaron todo y salió sola. */
    quitarDeLaMesa(miembroId: string) {
      enLaMesa = enLaMesa.filter((c) => c.miembro_id !== miembroId);
      avisarMesa();
    },
    /** Otra persona de la mesa se la quedó primero. */
    otroLaToma(miembroId: string, paga: { miembro_id: string; alias: string }) {
      tomadas.set(miembroId, paga);
      enLaMesa = enLaMesa.filter((c) => c.miembro_id !== miembroId);
      avisarMesa();
    },
    enLaMesa: () => structuredClone(enLaMesa),
    /** Cambia lo que trae la cuenta (le cancelaron o le agregaron algo); el aviso de la mesa lo da quien llama. */
    cambiarPartidas(dadas: PartidaSimulada[]) {
      const nuevas = armarPartidas(dadas, cuenta.partidas);
      cuenta = { ...cuenta, partidas: nuevas, consumo_centavos: sumar(nuevas), total_a_cobrar_centavos: sumar(nuevas) + (cuenta.propina_centavos ?? 0) };
      version += 1;
      comprobarCuenta ??= validador('CuentaComensal');
      const { valido, errores } = comprobarCuenta(cuenta);
      if (!valido) throw new Error(`La cuenta simulada no cumple el contrato: ${errores}`);
    },
    fijarPendientes(cantidad: number) {
      pendientes = cantidad;
    },
    /** La próxima acción se hace, pero su respuesta se pierde (la red se cae al volver). */
    perderRespuesta(metodo: Metodo) {
      perdidas[metodo] = (perdidas[metodo] ?? 0) + 1;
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
